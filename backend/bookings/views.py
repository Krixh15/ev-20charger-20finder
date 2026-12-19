from django.core.exceptions import ValidationError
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

from .models import Booking
from .serializers import BookingSerializer, CreateBookingSerializer
from .services import ConflictError, create_booking_atomic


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
        detail = exc.messages[0] if getattr(exc, "messages", None) else str(exc)
        return Response({"detail": detail}, status=status.HTTP_400_BAD_REQUEST)

    return Response(
        {"booking": BookingSerializer(booking).data},
        status=status.HTTP_201_CREATED,
    )
