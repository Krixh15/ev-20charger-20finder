import math
from decimal import Decimal
from urllib.parse import urlparse

from rest_framework import serializers

from .models import Charger

LOCATION_FIELDS = ("address", "lat", "lng")


class PublicChargerSerializer(serializers.ModelSerializer):
    is_busy_now = serializers.SerializerMethodField()

    class Meta:
        model = Charger
        fields = [
            "id",
            "title",
            "description",
            "address",
            "lat",
            "lng",
            "plug_type",
            "price_per_hour",
            "rating",
            "photo_url",
            "is_busy_now",
        ]
        read_only_fields = fields

    def get_is_busy_now(self, obj) -> bool:
        annotated = getattr(obj, "_is_busy_now", None)
        if annotated is not None:
            return bool(annotated)
        return obj.is_busy_now


class HostChargerSerializer(serializers.ModelSerializer):
    is_busy_now = serializers.SerializerMethodField()

    class Meta:
        model = Charger
        fields = [
            "id",
            "title",
            "description",
            "address",
            "lat",
            "lng",
            "plug_type",
            "price_per_hour",
            "rating",
            "photo_url",
            "is_active",
            "is_approved",
            "is_busy_now",
            "created_at",
        ]
        read_only_fields = ["id", "rating", "is_approved", "is_busy_now", "created_at"]

    def get_is_busy_now(self, obj) -> bool:
        annotated = getattr(obj, "_is_busy_now", None)
        if annotated is not None:
            return bool(annotated)
        return obj.is_busy_now

    def validate_title(self, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise serializers.ValidationError("Title cannot be blank.")
        return cleaned

    def validate_price_per_hour(self, value: Decimal) -> Decimal:
        if value <= 0:
            raise serializers.ValidationError("Price per hour must be greater than 0.")
        return value

    def validate_lat(self, value: float | None) -> float | None:
        if value is not None and (not math.isfinite(value) or not (-90 <= value <= 90)):
            raise serializers.ValidationError("Latitude must be between -90 and 90.")
        return value

    def validate_lng(self, value: float | None) -> float | None:
        if value is not None and (not math.isfinite(value) or not (-180 <= value <= 180)):
            raise serializers.ValidationError("Longitude must be between -180 and 180.")
        return value

    def validate_photo_url(self, value: str) -> str:
        url = value.strip()
        if not url:
            return ""
        if url.startswith("/") and not url.startswith("//"):
            return url
        parsed = urlparse(url)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            raise serializers.ValidationError("Photo URL must be an http(s) URL or relative path.")
        return url

    def validate(self, attrs):
        lat = attrs["lat"] if "lat" in attrs else getattr(self.instance, "lat", None)
        lng = attrs["lng"] if "lng" in attrs else getattr(self.instance, "lng", None)
        if (lat is None) != (lng is None):
            raise serializers.ValidationError("Latitude and longitude must be provided together.")
        return attrs

    def update(self, instance, validated_data):
        location_changed = any(
            field in validated_data and validated_data[field] != getattr(instance, field)
            for field in LOCATION_FIELDS
        )
        if location_changed and instance.is_approved:
            validated_data["is_approved"] = False
        return super().update(instance, validated_data)
