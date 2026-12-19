from rest_framework import serializers

from .models import Booking, WithdrawalRequest


class CreateBookingSerializer(serializers.Serializer):
    charger_id = serializers.IntegerField(min_value=1, max_value=2**63 - 1)
    start = serializers.DateTimeField()
    end = serializers.DateTimeField()


class ConfirmPaymentSerializer(serializers.Serializer):
    razorpay_payment_id = serializers.CharField(max_length=200)
    razorpay_order_id = serializers.CharField(max_length=200)
    razorpay_signature = serializers.CharField(
        max_length=512,
        required=False,
        allow_blank=True,
        default="",
    )


class BookingSerializer(serializers.ModelSerializer):
    charger_id = serializers.IntegerField(read_only=True)
    charger_title = serializers.CharField(source="charger.title", read_only=True)
    charger_address = serializers.CharField(source="charger.address", read_only=True)
    charger_plug_type = serializers.CharField(source="charger.plug_type", read_only=True)
    driver_id = serializers.IntegerField(read_only=True)
    driver_name = serializers.SerializerMethodField()

    class Meta:
        model = Booking
        fields = [
            "id",
            "charger_id",
            "charger_title",
            "charger_address",
            "charger_plug_type",
            "driver_id",
            "driver_name",
            "start",
            "end",
            "amount",
            "platform_fee",
            "host_earning",
            "status",
            "expires_at",
            "refund_status",
            "razorpay_order_id",
            "razorpay_payment_id",
            "razorpay_refund_id",
            "created_at",
        ]
        read_only_fields = fields

    def get_driver_name(self, obj) -> str:
        return obj.driver.first_name or obj.driver.email


class WalletSummarySerializer(serializers.Serializer):
    pending_balance = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    withdrawable_balance = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    total_earned = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    reserved_or_paid_out = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)


class CreateWithdrawalSerializer(serializers.Serializer):
    amount = serializers.DecimalField(max_digits=10, decimal_places=2)
    payout_method = serializers.CharField(max_length=10)
    payout_destination = serializers.CharField(max_length=255, allow_blank=True)


class WithdrawalRequestSerializer(serializers.ModelSerializer):
    class Meta:
        model = WithdrawalRequest
        fields = [
            "id",
            "amount",
            "payout_method",
            "payout_destination",
            "status",
            "admin_note",
            "created_at",
            "processed_at",
        ]
        read_only_fields = fields
