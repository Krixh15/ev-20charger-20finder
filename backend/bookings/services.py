from datetime import datetime, timedelta
from decimal import Decimal, ROUND_HALF_UP

from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from accounts.models import User
from chargers.models import Charger

from .models import Booking

MIN_DURATION_SECONDS = Decimal("1800")  # 30 minutes
MAX_DURATION_SECONDS = Decimal("86400")  # 24 hours
HOLD_DURATION = timedelta(minutes=15)
TWO_PLACES = Decimal("0.01")
MAX_AMOUNT = Decimal("999999.99")


class ConflictError(Exception):
    """Raised when a requested booking window overlaps an active booking or hold."""


def _duration_seconds(start: datetime, end: datetime) -> Decimal:
    delta = end - start
    return Decimal(delta.days * 86400 + delta.seconds) + (
        Decimal(delta.microseconds) / Decimal("1000000")
    )


def create_booking_atomic(
    driver: User,
    charger_id: int,
    start: datetime,
    end: datetime,
) -> Booking:
    if timezone.is_naive(start) or timezone.is_naive(end):
        raise ValidationError("Start and end times must include a timezone offset.")

    now = timezone.now()
    if start < now:
        raise ValidationError("Start time must be in the future.")
    if end <= start:
        raise ValidationError("End time must be after start time.")

    duration_seconds = _duration_seconds(start, end)
    if duration_seconds < MIN_DURATION_SECONDS:
        raise ValidationError("Minimum booking duration is 30 minutes.")
    if duration_seconds > MAX_DURATION_SECONDS:
        raise ValidationError("Maximum booking duration is 24 hours.")

    with transaction.atomic():
        try:
            charger = Charger.objects.select_for_update().get(
                pk=charger_id,
                is_approved=True,
                is_active=True,
            )
        except Charger.DoesNotExist as exc:
            raise ValidationError("Charger is not available for booking.") from exc

        host = charger.host
        if not host.is_approved or not host.is_active:
            raise ValidationError("Charger is not available for booking.")

        if driver.pk == charger.host_id:
            raise ValidationError("You cannot book your own charger.")

        has_overlap = (
            Booking.objects.filter(
                charger=charger,
                start__lt=end,
                end__gt=start,
            )
            .filter(
                Q(status=Booking.STATUS_PAID)
                | Q(status=Booking.STATUS_CREATED, expires_at__gt=now)
            )
            .exists()
        )
        if has_overlap:
            raise ConflictError(
                "This charger is already booked for the selected time window."
            )

        hours = duration_seconds / Decimal("3600")
        gross_amount = (hours * charger.price_per_hour).quantize(
            TWO_PLACES, rounding=ROUND_HALF_UP
        )
        if gross_amount <= Decimal("0.00") or gross_amount > MAX_AMOUNT:
            raise ValidationError("Calculated booking amount is out of supported range.")

        fee_percent = Decimal(str(settings.PLATFORM_FEE_PERCENT))
        platform_fee = (gross_amount * fee_percent / Decimal("100")).quantize(
            TWO_PLACES, rounding=ROUND_HALF_UP
        )
        host_earning = gross_amount - platform_fee

        return Booking.objects.create(
            driver=driver,
            charger=charger,
            start=start,
            end=end,
            amount=gross_amount,
            platform_fee=platform_fee,
            host_earning=host_earning,
            status=Booking.STATUS_CREATED,
            expires_at=now + HOLD_DURATION,
        )
