import hmac
from datetime import datetime, timedelta
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP

import razorpay
import requests
from django.conf import settings
from django.core.exceptions import PermissionDenied, ValidationError
from django.db import transaction
from django.db.models import Q, Sum
from django.utils import timezone
from razorpay.errors import GatewayError, SignatureVerificationError

from accounts.models import User
from chargers.models import Charger

from .models import Booking, WithdrawalRequest

MIN_DURATION_SECONDS = Decimal("1800")  # 30 minutes
MAX_DURATION_SECONDS = Decimal("86400")  # 24 hours
HOLD_DURATION = timedelta(minutes=15)
CANCELLATION_CUTOFF = timedelta(hours=1)
TWO_PLACES = Decimal("0.01")
PAISE_MULTIPLIER = Decimal("100")
MAX_AMOUNT = Decimal("999999.99")
MIN_WITHDRAWAL_AMOUNT = Decimal("100.00")
DUMMY_ORDER_PREFIX = "order_dummy_"
RAZORPAY_TIMEOUT_SECONDS = 10


class _TimeoutSession(requests.Session):
    def request(self, *args, **kwargs):
        kwargs.setdefault("timeout", RAZORPAY_TIMEOUT_SECONDS)
        return super().request(*args, **kwargs)


class ConflictError(Exception):
    """Raised when a booking slot or payment state conflicts with an existing booking."""


class PaymentConfigurationError(Exception):
    """Raised when Razorpay credentials are missing outside DEBUG dummy mode."""


def _duration_seconds(start: datetime, end: datetime) -> Decimal:
    delta = end - start
    return Decimal(delta.days * 86400 + delta.seconds) + (
        Decimal(delta.microseconds) / Decimal("1000000")
    )


def _has_overlapping_active_booking(
    charger: Charger,
    start: datetime,
    end: datetime,
    now: datetime,
    exclude_pk: int | None = None,
) -> bool:
    qs = Booking.objects.filter(
        charger=charger,
        start__lt=end,
        end__gt=start,
    ).filter(
        Q(status=Booking.STATUS_PAID)
        | Q(status=Booking.STATUS_CREATED, expires_at__gt=now)
    )
    if exclude_pk is not None:
        qs = qs.exclude(pk=exclude_pk)
    return qs.exists()


def _payment_mode() -> tuple[str, str, bool]:
    key_id = (getattr(settings, "RAZORPAY_KEY_ID", "") or "").strip()
    key_secret = (getattr(settings, "RAZORPAY_KEY_SECRET", "") or "").strip()
    if not key_id and not key_secret and settings.DEBUG:
        return "", "", True
    if not key_id or not key_secret:
        raise PaymentConfigurationError("Payment gateway is not configured.")
    return key_id, key_secret, False


def _get_razorpay_client() -> razorpay.Client:
    key_id, key_secret, dummy_mode = _payment_mode()
    if dummy_mode:
        raise PaymentConfigurationError("Razorpay client is unavailable in dummy mode.")
    return razorpay.Client(auth=(key_id, key_secret), session=_TimeoutSession())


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

        now = timezone.now()
        if start < now:
            raise ValidationError("Start time must be in the future.")

        host = charger.host
        if not host.is_approved or not host.is_active:
            raise ValidationError("Charger is not available for booking.")

        if driver.pk == charger.host_id:
            raise ValidationError("You cannot book your own charger.")

        if _has_overlapping_active_booking(charger, start, end, now):
            raise ConflictError(
                "This charger is already booked for the selected time window."
            )

        gross_amount = (
            (duration_seconds * charger.price_per_hour) / Decimal("3600")
        ).quantize(TWO_PLACES, rounding=ROUND_HALF_UP)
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


def create_razorpay_order_for_booking(booking: Booking) -> dict:
    key_id, _, dummy_mode = _payment_mode()

    with transaction.atomic():
        locked = Booking.objects.select_for_update().get(pk=booking.pk)
        now = timezone.now()

        if locked.status != Booking.STATUS_CREATED:
            raise ValidationError("Only pending bookings can initiate payment.")
        if locked.expires_at is None or locked.expires_at <= now:
            raise ValidationError("This booking hold has expired.")

        amount_paise = int(
            (locked.amount * PAISE_MULTIPLIER).to_integral_value(rounding=ROUND_HALF_UP)
        )
        if amount_paise <= 0:
            raise ValidationError("Booking amount must be positive.")

        if locked.razorpay_order_id:
            return {
                "order_id": locked.razorpay_order_id,
                "amount_paise": amount_paise,
                "key_id": key_id,
                "dummy_mode": dummy_mode,
            }

        if dummy_mode:
            order_id = f"{DUMMY_ORDER_PREFIX}{locked.pk}"
        else:
            client = _get_razorpay_client()
            order = client.order.create(
                {
                    "amount": amount_paise,
                    "currency": "INR",
                    "receipt": f"booking_{locked.pk}",
                    "notes": {"booking_id": str(locked.pk)},
                }
            )
            order_id = str((order or {}).get("id") or "").strip()
            if not order_id:
                raise GatewayError("Invalid order response from payment gateway.")

        locked.razorpay_order_id = order_id
        locked.save(update_fields=["razorpay_order_id"])

        return {
            "order_id": order_id,
            "amount_paise": amount_paise,
            "key_id": key_id,
            "dummy_mode": dummy_mode,
        }


def finalize_booking_payment(
    booking_id: int,
    payment_id: str,
    order_id: str,
    signature: str | None = None,
    verify_signature: bool = True,
) -> Booking:
    payment_id = (payment_id or "").strip()
    order_id = (order_id or "").strip()
    signature = (signature or "").strip()

    if not payment_id or not order_id:
        raise ValidationError("Payment ID and order ID are required.")

    conflict_message: str | None = None

    with transaction.atomic():
        charger_id = Booking.objects.values_list("charger_id", flat=True).get(
            pk=booking_id
        )
        # Lock Charger before Booking to match create_booking_atomic lock ordering.
        charger = Charger.objects.select_for_update().get(pk=charger_id)
        booking = Booking.objects.select_for_update().get(pk=booking_id)
        now = timezone.now()

        backfilled_order_id = False
        if booking.razorpay_order_id:
            if not hmac.compare_digest(booking.razorpay_order_id, order_id):
                raise ValidationError("Payment order does not match this booking.")
        elif verify_signature:
            raise ValidationError("No payment order exists for this booking.")
        else:
            booking.razorpay_order_id = order_id
            backfilled_order_id = True

        if verify_signature:
            _, _, dummy_mode = _payment_mode()
            if dummy_mode:
                if not booking.razorpay_order_id.startswith(DUMMY_ORDER_PREFIX):
                    raise ValidationError("Invalid payment signature.")
            else:
                if not signature:
                    raise ValidationError("Invalid payment signature.")
                client = _get_razorpay_client()
                try:
                    client.utility.verify_payment_signature(
                        {
                            "razorpay_order_id": order_id,
                            "razorpay_payment_id": payment_id,
                            "razorpay_signature": signature,
                        }
                    )
                except SignatureVerificationError as exc:
                    raise ValidationError("Invalid payment signature.") from exc

        if booking.status == Booking.STATUS_PAID:
            if booking.razorpay_payment_id == payment_id:
                return booking
            conflict_message = "Booking is already paid with a different payment."
        elif booking.status != Booking.STATUS_CREATED:
            update_fields: list[str] = []
            if backfilled_order_id:
                update_fields.append("razorpay_order_id")
            if booking.status == Booking.STATUS_CANCELLED:
                if not booking.razorpay_payment_id:
                    booking.razorpay_payment_id = payment_id
                    update_fields.append("razorpay_payment_id")
                if booking.refund_status == Booking.REFUND_NONE:
                    booking.refund_status = Booking.REFUND_REQUESTED
                    update_fields.append("refund_status")
                conflict_message = "Booking was cancelled; a refund has been requested."
            else:
                conflict_message = "Booking can no longer accept payment."
            if update_fields:
                booking.save(update_fields=update_fields)
        else:
            if _has_overlapping_active_booking(
                charger, booking.start, booking.end, now, exclude_pk=booking.pk
            ):
                booking.status = Booking.STATUS_CANCELLED
                booking.refund_status = Booking.REFUND_REQUESTED
                booking.razorpay_payment_id = payment_id
                update_fields = ["status", "refund_status", "razorpay_payment_id"]
                if backfilled_order_id:
                    update_fields.append("razorpay_order_id")
                booking.save(update_fields=update_fields)
                hold_expired = booking.expires_at is None or booking.expires_at <= now
                if hold_expired:
                    conflict_message = (
                        "Booking hold expired and the slot was taken by another driver; "
                        "a refund has been requested."
                    )
                else:
                    conflict_message = (
                        "This slot is already taken by another driver; "
                        "a refund has been requested."
                    )
            else:
                booking.status = Booking.STATUS_PAID
                booking.razorpay_payment_id = payment_id
                update_fields = ["status", "razorpay_payment_id"]
                if backfilled_order_id:
                    update_fields.append("razorpay_order_id")
                booking.save(update_fields=update_fields)
                return booking

    raise ConflictError(conflict_message)


def cancel_paid_booking(booking: Booking, actor: User) -> Booking:
    if booking.driver_id != actor.pk:
        raise PermissionDenied("You can only cancel your own bookings.")

    with transaction.atomic():
        locked = Booking.objects.select_for_update().get(pk=booking.pk)
        if locked.driver_id != actor.pk:
            raise PermissionDenied("You can only cancel your own bookings.")
        if locked.status != Booking.STATUS_PAID:
            raise ValidationError("Only paid bookings can be cancelled.")

        now = timezone.now()
        if now > locked.start - CANCELLATION_CUTOFF:
            raise ValidationError(
                "Bookings can only be cancelled at least 1 hour before start time."
            )

        locked.status = Booking.STATUS_CANCELLED
        locked.refund_status = Booking.REFUND_REQUESTED
        locked.save(update_fields=["status", "refund_status"])
        return locked


def _sum_decimal(qs, field_name: str) -> Decimal:
    total = qs.aggregate(total=Sum(field_name))["total"]
    if total is None:
        return Decimal("0.00")
    return total.quantize(TWO_PLACES, rounding=ROUND_HALF_UP)


def get_host_wallet_summary(host: User) -> dict:
    now = timezone.now()
    host_bookings = Booking.objects.filter(charger__host=host)
    pending_balance = _sum_decimal(
        host_bookings.filter(status=Booking.STATUS_PAID, end__gt=now),
        "host_earning",
    )
    total_earned = _sum_decimal(
        host_bookings.filter(
            status__in=[Booking.STATUS_PAID, Booking.STATUS_COMPLETED],
            end__lte=now,
        ),
        "host_earning",
    )
    reserved_or_paid_out = _sum_decimal(
        WithdrawalRequest.objects.filter(
            host=host,
            status__in=[
                WithdrawalRequest.STATUS_PENDING,
                WithdrawalRequest.STATUS_PAID,
            ],
        ),
        "amount",
    )
    withdrawable_balance = total_earned - reserved_or_paid_out
    return {
        "pending_balance": pending_balance,
        "withdrawable_balance": withdrawable_balance,
        "total_earned": total_earned,
        "reserved_or_paid_out": reserved_or_paid_out,
    }


def create_withdrawal_request(
    host: User,
    amount: Decimal,
    payout_method: str,
    payout_destination: str,
) -> WithdrawalRequest:
    method = (payout_method or "").strip().lower()
    if method not in (WithdrawalRequest.METHOD_UPI, WithdrawalRequest.METHOD_BANK):
        raise ValidationError("Payout method must be 'upi' or 'bank'.")

    destination = (payout_destination or "").strip()
    if not destination:
        raise ValidationError("Payout destination is required.")
    if len(destination) > 255:
        raise ValidationError("Payout destination must be at most 255 characters.")

    try:
        parsed_amount = amount if isinstance(amount, Decimal) else Decimal(str(amount))
    except (InvalidOperation, ValueError, TypeError) as exc:
        raise ValidationError("Amount must be a valid decimal.") from exc

    if not parsed_amount.is_finite():
        raise ValidationError("Amount must be a valid decimal.")
    quantized_amount = parsed_amount.quantize(TWO_PLACES)
    if parsed_amount != quantized_amount:
        raise ValidationError("Amount can have at most 2 decimal places.")
    if quantized_amount < MIN_WITHDRAWAL_AMOUNT:
        raise ValidationError("Minimum withdrawal amount is ₹100.00.")

    with transaction.atomic():
        locked_host = User.objects.select_for_update().get(pk=host.pk)
        if locked_host.role != User.ROLE_HOST:
            raise PermissionDenied("Only hosts can request withdrawals.")

        summary = get_host_wallet_summary(locked_host)
        if quantized_amount > summary["withdrawable_balance"]:
            raise ValidationError(
                "Withdrawal amount exceeds your withdrawable balance."
            )

        return WithdrawalRequest.objects.create(
            host=locked_host,
            amount=quantized_amount,
            payout_method=method,
            payout_destination=destination,
            status=WithdrawalRequest.STATUS_PENDING,
        )
