import hashlib
import hmac
import json
import logging

from django.conf import settings
from django.core.exceptions import PermissionDenied, ValidationError
from django.http import JsonResponse
from django.shortcuts import get_object_or_404
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_POST
from razorpay.errors import BadRequestError, GatewayError, ServerError
from rest_framework import status
from rest_framework.decorators import (
    api_view,
    authentication_classes,
    permission_classes,
)
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from accounts.models import User
from accounts.views import CookieSessionAuthentication

from .models import Booking, WithdrawalRequest
from .serializers import (
    BookingSerializer,
    ConfirmPaymentSerializer,
    CreateBookingSerializer,
    CreateWithdrawalSerializer,
    WalletSummarySerializer,
    WithdrawalRequestSerializer,
)
from .services import (
    ConflictError,
    PaymentConfigurationError,
    cancel_paid_booking,
    create_booking_atomic,
    create_razorpay_order_for_booking,
    create_withdrawal_request,
    finalize_booking_payment,
    get_host_wallet_summary,
)

logger = logging.getLogger(__name__)


def _validation_error_detail(exc: ValidationError) -> str:
    return exc.messages[0] if getattr(exc, "messages", None) else str(exc)


@api_view(["GET", "POST"])
@authentication_classes([CookieSessionAuthentication])
@permission_classes([IsAuthenticated])
def bookings_view(request):
    if request.method == "GET":
        scope = request.query_params.get("scope", "").strip().lower()
        if scope == "host":
            if request.user.role != User.ROLE_HOST:
                return Response(
                    {"detail": "Host access required."},
                    status=status.HTTP_403_FORBIDDEN,
                )
            bookings = Booking.objects.filter(charger__host=request.user)
        elif scope in ("", "driver"):
            bookings = Booking.objects.filter(driver=request.user)
        else:
            return Response(
                {"detail": "Invalid scope filter."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        bookings = bookings.select_related("charger", "driver").order_by(
            "-created_at", "-id"
        )
        return Response(BookingSerializer(bookings, many=True).data)

    serializer = CreateBookingSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)

    try:
        booking = create_booking_atomic(
            driver=request.user,
            charger_id=serializer.validated_data["charger_id"],
            start=serializer.validated_data["start"],
            end=serializer.validated_data["end"],
        )
    except ConflictError as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
    except ValidationError as exc:
        return Response(
            {"detail": _validation_error_detail(exc)},
            status=status.HTTP_400_BAD_REQUEST,
        )

    return Response(
        {"booking": BookingSerializer(booking).data},
        status=status.HTTP_201_CREATED,
    )


@api_view(["POST"])
@authentication_classes([CookieSessionAuthentication])
@permission_classes([IsAuthenticated])
def create_order_view(request, pk: int):
    booking = get_object_or_404(Booking, pk=pk, driver=request.user)

    try:
        order_data = create_razorpay_order_for_booking(booking)
    except PaymentConfigurationError as exc:
        return Response(
            {"detail": str(exc)},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )
    except ValidationError as exc:
        return Response(
            {"detail": _validation_error_detail(exc)},
            status=status.HTTP_400_BAD_REQUEST,
        )
    except (BadRequestError, GatewayError, ServerError, OSError):
        logger.exception("Razorpay order creation failed for booking %s", booking.pk)
        return Response(
            {"detail": "Unable to create payment order."},
            status=status.HTTP_502_BAD_GATEWAY,
        )

    return Response(order_data, status=status.HTTP_200_OK)


@api_view(["POST"])
@authentication_classes([CookieSessionAuthentication])
@permission_classes([IsAuthenticated])
def confirm_payment_view(request, pk: int):
    booking = get_object_or_404(Booking, pk=pk, driver=request.user)
    serializer = ConfirmPaymentSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)

    try:
        updated = finalize_booking_payment(
            booking_id=booking.pk,
            payment_id=serializer.validated_data["razorpay_payment_id"],
            order_id=serializer.validated_data["razorpay_order_id"],
            signature=serializer.validated_data["razorpay_signature"],
            verify_signature=True,
        )
    except PaymentConfigurationError as exc:
        return Response(
            {"detail": str(exc)},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )
    except ConflictError as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
    except ValidationError as exc:
        return Response(
            {"detail": _validation_error_detail(exc)},
            status=status.HTTP_400_BAD_REQUEST,
        )

    return Response(
        {"booking": BookingSerializer(updated).data},
        status=status.HTTP_200_OK,
    )


@api_view(["POST"])
@authentication_classes([CookieSessionAuthentication])
@permission_classes([IsAuthenticated])
def cancel_booking_view(request, pk: int):
    booking = get_object_or_404(Booking, pk=pk, driver=request.user)

    try:
        updated = cancel_paid_booking(booking, request.user)
    except PermissionDenied as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_403_FORBIDDEN)
    except ValidationError as exc:
        return Response(
            {"detail": _validation_error_detail(exc)},
            status=status.HTTP_400_BAD_REQUEST,
        )

    return Response(
        {"booking": BookingSerializer(updated).data},
        status=status.HTTP_200_OK,
    )


@csrf_exempt
@require_POST
def razorpay_webhook_view(request):
    secret = (getattr(settings, "RAZORPAY_WEBHOOK_SECRET", "") or "").strip()
    if not secret:
        return JsonResponse(
            {"detail": "Webhook secret is not configured."},
            status=403,
        )

    signature = request.headers.get("X-Razorpay-Signature", "").strip()
    if not signature:
        return JsonResponse({"detail": "Missing webhook signature."}, status=403)

    expected_signature = hmac.new(
        secret.encode("utf-8"),
        request.body,
        hashlib.sha256,
    ).hexdigest()
    if not hmac.compare_digest(
        expected_signature.encode("utf-8"),
        signature.encode("utf-8"),
    ):
        return JsonResponse({"detail": "Invalid webhook signature."}, status=403)

    try:
        payload = json.loads(request.body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return JsonResponse({"detail": "Invalid JSON payload."}, status=400)

    if not isinstance(payload, dict):
        return JsonResponse({"detail": "Invalid webhook payload."}, status=400)

    if payload.get("event") != "payment.captured":
        return JsonResponse({"status": "ignored"}, status=200)

    event_payload = payload.get("payload")
    payment_wrapper = event_payload.get("payment") if isinstance(event_payload, dict) else None
    payment_entity = payment_wrapper.get("entity") if isinstance(payment_wrapper, dict) else None
    if not isinstance(payment_entity, dict):
        return JsonResponse({"detail": "Invalid payment entity."}, status=400)

    payment_id = str(payment_entity.get("id") or "").strip()
    order_id = str(payment_entity.get("order_id") or "").strip()
    notes = payment_entity.get("notes")
    raw_booking_id = notes.get("booking_id") if isinstance(notes, dict) else None

    if not payment_id:
        return JsonResponse({"detail": "Missing payment id."}, status=400)

    booking = None
    if order_id:
        booking = Booking.objects.filter(razorpay_order_id=order_id).first()
    if booking is None and raw_booking_id is not None:
        try:
            parsed_booking_id = int(raw_booking_id)
        except (TypeError, ValueError):
            parsed_booking_id = None
        if parsed_booking_id is not None:
            booking = Booking.objects.filter(pk=parsed_booking_id).first()

    if booking is None:
        return JsonResponse({"status": "ignored"}, status=200)

    effective_order_id = order_id or booking.razorpay_order_id
    if not effective_order_id:
        return JsonResponse({"detail": "Missing order id."}, status=400)

    try:
        finalize_booking_payment(
            booking_id=booking.pk,
            payment_id=payment_id,
            order_id=effective_order_id,
            verify_signature=False,
        )
    except Booking.DoesNotExist:
        return JsonResponse({"status": "ignored"}, status=200)
    except ConflictError as exc:
        return JsonResponse(
            {"status": "refund_requested", "detail": str(exc)},
            status=200,
        )
    except ValidationError as exc:
        return JsonResponse(
            {"detail": _validation_error_detail(exc)},
            status=400,
        )

    return JsonResponse({"status": "ok"}, status=200)


@api_view(["GET"])
@authentication_classes([CookieSessionAuthentication])
@permission_classes([IsAuthenticated])
def host_wallet_view(request):
    if request.user.role != User.ROLE_HOST:
        return Response(
            {"detail": "Host access required."},
            status=status.HTTP_403_FORBIDDEN,
        )

    summary = get_host_wallet_summary(request.user)
    withdrawals = WithdrawalRequest.objects.filter(host=request.user).order_by(
        "-created_at", "-id"
    )
    return Response(
        {
            "summary": WalletSummarySerializer(summary).data,
            "withdrawals": WithdrawalRequestSerializer(withdrawals, many=True).data,
        },
        status=status.HTTP_200_OK,
    )


@api_view(["POST"])
@authentication_classes([CookieSessionAuthentication])
@permission_classes([IsAuthenticated])
def host_wallet_withdraw_view(request):
    if request.user.role != User.ROLE_HOST:
        return Response(
            {"detail": "Host access required."},
            status=status.HTTP_403_FORBIDDEN,
        )

    serializer = CreateWithdrawalSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)

    try:
        withdrawal = create_withdrawal_request(
            host=request.user,
            amount=serializer.validated_data["amount"],
            payout_method=serializer.validated_data["payout_method"],
            payout_destination=serializer.validated_data["payout_destination"],
        )
    except PermissionDenied as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_403_FORBIDDEN)
    except ValidationError as exc:
        return Response(
            {"detail": _validation_error_detail(exc)},
            status=status.HTTP_400_BAD_REQUEST,
        )

    summary = get_host_wallet_summary(request.user)
    return Response(
        {
            "withdrawal": WithdrawalRequestSerializer(withdrawal).data,
            "summary": WalletSummarySerializer(summary).data,
        },
        status=status.HTTP_201_CREATED,
    )
