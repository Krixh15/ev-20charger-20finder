from decimal import Decimal

from django.db import models

from accounts.models import User
from chargers.models import Charger


class Booking(models.Model):
    STATUS_CREATED = 'created'
    STATUS_PAID = 'paid'
    STATUS_CANCELLED = 'cancelled'
    STATUS_COMPLETED = 'completed'

    STATUS_CHOICES = [
        (STATUS_CREATED, 'Created'),
        (STATUS_PAID, 'Paid'),
        (STATUS_CANCELLED, 'Cancelled'),
        (STATUS_COMPLETED, 'Completed'),
    ]

    REFUND_NONE = 'none'
    REFUND_REQUESTED = 'requested'
    REFUND_REFUNDED = 'refunded'

    REFUND_STATUS_CHOICES = [
        (REFUND_NONE, 'None'),
        (REFUND_REQUESTED, 'Requested'),
        (REFUND_REFUNDED, 'Refunded'),
    ]

    driver = models.ForeignKey(User, on_delete=models.CASCADE, related_name='bookings')
    charger = models.ForeignKey(Charger, on_delete=models.PROTECT, related_name='bookings')
    start = models.DateTimeField()
    end = models.DateTimeField()
    amount = models.DecimalField(max_digits=8, decimal_places=2)
    platform_fee = models.DecimalField(max_digits=8, decimal_places=2, default=Decimal('0.00'))
    host_earning = models.DecimalField(max_digits=8, decimal_places=2, default=Decimal('0.00'))
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default=STATUS_CREATED)
    expires_at = models.DateTimeField(null=True, blank=True)
    refund_status = models.CharField(
        max_length=20,
        choices=REFUND_STATUS_CHOICES,
        default=REFUND_NONE,
    )

    created_at = models.DateTimeField(auto_now_add=True)

    # Payment fields
    razorpay_order_id = models.CharField(max_length=200, blank=True)
    razorpay_payment_id = models.CharField(max_length=200, blank=True)
    razorpay_refund_id = models.CharField(max_length=200, blank=True, default='')

    def __str__(self):
        return f"Booking {self.pk} by {self.driver} for {self.charger}"
