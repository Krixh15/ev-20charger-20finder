import secrets
from datetime import datetime, timedelta

from django.conf import settings
from django.contrib.auth import authenticate, login, logout
from django.contrib.auth.hashers import check_password, make_password
from django.core.mail import send_mail
from django.db import IntegrityError, transaction
from django.middleware.csrf import get_token
from django.utils import timezone
from django.views.decorators.csrf import ensure_csrf_cookie
from rest_framework import status
from rest_framework.authentication import SessionAuthentication
from rest_framework.decorators import (
    api_view,
    authentication_classes,
    permission_classes,
)
from rest_framework.permissions import AllowAny, IsAdminUser, IsAuthenticated
from rest_framework.response import Response

from bookings.models import Booking
from chargers.models import Charger

from .models import User
from .serializers import (
    LoginSerializer,
    SignupSerializer,
    UserSerializer,
    VerifyOtpSerializer,
)

PENDING_SIGNUP_SESSION_KEY = "pending_signup"
OTP_EXPIRY_MINUTES = 10
MAX_OTP_ATTEMPTS = 5
ALLOWED_PUBLIC_ROLES = (User.ROLE_DRIVER, User.ROLE_HOST)


class CookieSessionAuthentication(SessionAuthentication):
    """SessionAuthentication that reports a challenge header so unauthenticated calls return 401."""

    def authenticate_header(self, request):
        return "Session"


def require_csrf(view_func):
    """Clear DRF's csrf_exempt flag so CsrfViewMiddleware enforces CSRF on anonymous auth POSTs."""
    view_func.csrf_exempt = False
    return view_func


@api_view(["GET"])
@permission_classes([AllowAny])
@ensure_csrf_cookie
def csrf_token_view(request):
    return Response({"csrfToken": get_token(request)})


@api_view(["GET"])
@authentication_classes([CookieSessionAuthentication])
@permission_classes([IsAuthenticated])
def me_view(request):
    return Response({"user": UserSerializer(request.user).data})


@require_csrf
@api_view(["POST"])
@permission_classes([AllowAny])
def signup_view(request):
    serializer = SignupSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)

    name = serializer.validated_data["name"]
    email = serializer.validated_data["email"]
    password = serializer.validated_data["password"]
    role = serializer.validated_data["role"]

    otp = f"{secrets.randbelow(900000) + 100000}"
    send_mail(
        "Your OTP for EV ChargeShare Signup",
        f"Your OTP is: {otp}\nThis code expires in {OTP_EXPIRY_MINUTES} minutes.",
        settings.DEFAULT_FROM_EMAIL,
        [email],
        fail_silently=False,
    )

    request.session[PENDING_SIGNUP_SESSION_KEY] = {
        "name": name,
        "email": email,
        "password_hash": make_password(password),
        "role": role,
        "otp_hash": make_password(otp),
        "expires_at": (timezone.now() + timedelta(minutes=OTP_EXPIRY_MINUTES)).isoformat(),
        "attempts": 0,
    }
    return Response({"message": "OTP sent"}, status=status.HTTP_200_OK)


@require_csrf
@api_view(["POST"])
@permission_classes([AllowAny])
def verify_otp_view(request):
    serializer = VerifyOtpSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)

    email = serializer.validated_data["email"]
    otp = serializer.validated_data["otp"]

    pending = request.session.get(PENDING_SIGNUP_SESSION_KEY)
    if not isinstance(pending, dict):
        return Response(
            {"detail": "No pending signup found. Please request a new OTP."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    stored_email = pending.get("email")
    if not isinstance(stored_email, str) or not secrets.compare_digest(
        email.encode("utf-8"), stored_email.encode("utf-8")
    ):
        return Response(
            {"detail": "Email does not match pending signup."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    expires_at_raw = pending.get("expires_at")
    try:
        expires_at = datetime.fromisoformat(expires_at_raw) if isinstance(expires_at_raw, str) else None
    except ValueError:
        expires_at = None
    if expires_at is None or timezone.is_naive(expires_at) or timezone.now() > expires_at:
        request.session.pop(PENDING_SIGNUP_SESSION_KEY, None)
        return Response(
            {"detail": "OTP has expired. Please sign up again."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    attempts = int(pending.get("attempts", 0))
    if attempts >= MAX_OTP_ATTEMPTS:
        request.session.pop(PENDING_SIGNUP_SESSION_KEY, None)
        return Response(
            {"detail": "Too many invalid OTP attempts. Please sign up again."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    if not check_password(otp, pending.get("otp_hash", "")):
        attempts += 1
        if attempts >= MAX_OTP_ATTEMPTS:
            request.session.pop(PENDING_SIGNUP_SESSION_KEY, None)
            return Response(
                {"detail": "Too many invalid OTP attempts. Please sign up again."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        pending["attempts"] = attempts
        request.session[PENDING_SIGNUP_SESSION_KEY] = pending
        request.session.modified = True
        return Response({"detail": "Invalid OTP."}, status=status.HTTP_400_BAD_REQUEST)

    role = pending.get("role")
    if role not in ALLOWED_PUBLIC_ROLES:
        request.session.pop(PENDING_SIGNUP_SESSION_KEY, None)
        return Response(
            {"detail": "Invalid signup role."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    try:
        with transaction.atomic():
            user = User(
                username=stored_email,
                email=stored_email,
                first_name=pending.get("name", ""),
                role=role,
                is_approved=(role != User.ROLE_HOST),
                is_staff=False,
                is_superuser=False,
                is_active=True,
            )
            user.password = pending["password_hash"]
            user.save()
    except IntegrityError:
        request.session.pop(PENDING_SIGNUP_SESSION_KEY, None)
        return Response(
            {"detail": "A user with that email already exists."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    request.session.pop(PENDING_SIGNUP_SESSION_KEY, None)
    login(request, user, backend="django.contrib.auth.backends.ModelBackend")
    return Response({"user": UserSerializer(user).data}, status=status.HTTP_201_CREATED)


@require_csrf
@api_view(["POST"])
@permission_classes([AllowAny])
def login_view(request):
    serializer = LoginSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)

    email = serializer.validated_data["email"]
    password = serializer.validated_data["password"]
    user = authenticate(request, username=email, password=password)
    if user is None or not user.is_active:
        return Response(
            {"detail": "Invalid email or password."},
            status=status.HTTP_401_UNAUTHORIZED,
        )

    login(request, user)
    return Response({"user": UserSerializer(user).data}, status=status.HTTP_200_OK)


@require_csrf
@api_view(["POST"])
@permission_classes([AllowAny])
def logout_view(request):
    logout(request)
    return Response({"status": "ok"}, status=status.HTTP_200_OK)


@api_view(["GET"])
@permission_classes([IsAdminUser])
def admin_overview_view(request):
    return Response(
        {
            "users": {
                "total": User.objects.count(),
                "pending_hosts": User.objects.filter(
                    role=User.ROLE_HOST, is_approved=False
                ).count(),
            },
            "chargers": {
                "total": Charger.objects.count(),
                "pending_approval": Charger.objects.filter(is_approved=False).count(),
            },
            "bookings": {
                "total": Booking.objects.count(),
            },
        }
    )
