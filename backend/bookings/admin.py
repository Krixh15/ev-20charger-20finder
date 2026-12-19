from django.contrib import admin, messages

from .models import Booking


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
