from django.contrib import admin, messages
from django.utils import timezone

from .models import Booking, WithdrawalRequest


@admin.register(Booking)
class BookingAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "driver",
        "charger",
        "start",
        "end",
        "amount",
        "platform_fee",
        "host_earning",
        "status",
        "refund_status",
        "expires_at",
    )
    list_filter = ("status", "refund_status")
    search_fields = ("driver__username", "driver__email", "charger__title", "razorpay_order_id", "razorpay_payment_id")
    actions = ("mark_refunded",)

    @admin.action(description="Mark selected refund-requested bookings as refunded")
    def mark_refunded(self, request, queryset):
        updated = queryset.filter(refund_status=Booking.REFUND_REQUESTED).update(
            refund_status=Booking.REFUND_REFUNDED
        )
        self.message_user(
            request,
            f"Marked {updated} booking(s) as refunded.",
            level=messages.SUCCESS,
        )


@admin.register(WithdrawalRequest)
class WithdrawalRequestAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "host",
        "amount",
        "payout_method",
        "payout_destination",
        "status",
        "created_at",
        "processed_at",
    )
    list_filter = ("status", "payout_method")
    search_fields = ("host__username", "host__email", "payout_destination")
    readonly_fields = ("created_at", "processed_at")
    actions = ("mark_paid", "mark_rejected")

    @admin.action(description="Mark selected pending withdrawals as paid")
    def mark_paid(self, request, queryset):
        updated = queryset.filter(status=WithdrawalRequest.STATUS_PENDING).update(
            status=WithdrawalRequest.STATUS_PAID,
            processed_at=timezone.now(),
        )
        self.message_user(
            request,
            f"Marked {updated} withdrawal request(s) as paid.",
            level=messages.SUCCESS,
        )

    @admin.action(description="Mark selected pending withdrawals as rejected")
    def mark_rejected(self, request, queryset):
        updated = queryset.filter(status=WithdrawalRequest.STATUS_PENDING).update(
            status=WithdrawalRequest.STATUS_REJECTED,
            processed_at=timezone.now(),
        )
        self.message_user(
            request,
            f"Marked {updated} withdrawal request(s) as rejected.",
            level=messages.SUCCESS,
        )
