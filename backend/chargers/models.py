from decimal import Decimal

from django.core.validators import MinValueValidator
from django.db import models
from django.utils import timezone

from accounts.models import User


class Charger(models.Model):
    PLUG_TYPE_CHOICES = [
        ("type2", "Type2"),
        ("ccs", "CCS"),
        ("chademo", "CHAdeMO"),
    ]

    host = models.ForeignKey(User, on_delete=models.CASCADE, related_name="chargers")
    title = models.CharField(max_length=200)
    description = models.TextField(blank=True)
    address = models.CharField(max_length=255, blank=True)
    lat = models.FloatField(null=True, blank=True)
    lng = models.FloatField(null=True, blank=True)
    plug_type = models.CharField(max_length=20, choices=PLUG_TYPE_CHOICES, default="type2")
    price_per_hour = models.DecimalField(
        max_digits=8,
        decimal_places=2,
        default=Decimal("50.00"),
        validators=[MinValueValidator(Decimal("0.01"))],
    )
    rating = models.FloatField(default=5.0)
    photo_url = models.CharField(max_length=500, blank=True)

    is_active = models.BooleanField(default=True)
    is_approved = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return f"{self.title} ({self.get_plug_type_display()})"

    @property
    def is_busy_now(self) -> bool:
        now = timezone.now()
        return self.bookings.filter(status="paid", start__lte=now, end__gt=now).exists()
