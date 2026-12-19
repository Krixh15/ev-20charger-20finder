import math
from datetime import datetime, time, timedelta

from django.db.models import Exists, OuterRef, ProtectedError, Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import status
from rest_framework.decorators import (
    api_view,
    authentication_classes,
    permission_classes,
)
from rest_framework.permissions import AllowAny, BasePermission, IsAuthenticated
from rest_framework.response import Response

from accounts.models import User
from accounts.views import CookieSessionAuthentication
from bookings.models import Booking

from .models import Charger
from .ocm import fetch_public_chargers
from .serializers import HostChargerSerializer, PublicChargerSerializer

DEFAULT_DISTANCE_KM = 25
ALLOWED_PRICING_FILTERS = {"", "all", "private", "free", "paid", "unknown"}
_PLUG_TOKENS = {
    "type2": ("type 2", "type2"),
    "ccs": ("ccs",),
    "chademo": ("chademo",),
}


class IsHost(BasePermission):
    def has_permission(self, request, view) -> bool:
        return bool(
            request.user
            and request.user.is_authenticated
            and request.user.role == User.ROLE_HOST
        )


def _with_busy_annotation(queryset):
    now = timezone.now()
    active_paid = Booking.objects.filter(
        charger=OuterRef("pk"),
        status=Booking.STATUS_PAID,
        start__lte=now,
        end__gt=now,
    )
    return queryset.annotate(_is_busy_now=Exists(active_paid))


def _visible_chargers_queryset():
    return _with_busy_annotation(
        Charger.objects.filter(
            is_approved=True,
            is_active=True,
            host__is_approved=True,
            host__is_active=True,
        )
    )


def _parse_location_params(params) -> tuple[float | None, float | None, int] | Response:
    lat_raw = params.get("lat", "").strip()
    lng_raw = params.get("lng", "").strip()

    if bool(lat_raw) != bool(lng_raw):
        return Response(
            {"detail": "Both lat and lng are required when filtering by location."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    lat: float | None = None
    lng: float | None = None
    if lat_raw and lng_raw:
        try:
            lat = float(lat_raw)
            lng = float(lng_raw)
        except ValueError:
            return Response(
                {"detail": "Invalid lat or lng coordinate."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if not (math.isfinite(lat) and -90 <= lat <= 90 and math.isfinite(lng) and -180 <= lng <= 180):
            return Response(
                {"detail": "Coordinates out of valid range."},
                status=status.HTTP_400_BAD_REQUEST,
            )

    distance_raw = params.get("distance_km", "").strip()
    if distance_raw:
        try:
            distance_km = int(distance_raw)
        except ValueError:
            return Response(
                {"detail": "Invalid distance_km."},
                status=status.HTTP_400_BAD_REQUEST,
            )
    else:
        distance_km = DEFAULT_DISTANCE_KM
    distance_km = max(1, min(100, distance_km))
    return (lat, lng, distance_km)


def _matches_plug(connections: list[str], plug: str) -> bool:
    if plug == "type2":
        return any(
            ("type 2" in lowered or "type2" in lowered) and "ccs" not in lowered
            for conn in connections
            if (lowered := conn.lower())
        )
    tokens = _PLUG_TOKENS.get(plug, (plug,))
    return any(token in conn.lower() for conn in connections for token in tokens)


@api_view(["GET"])
@permission_classes([AllowAny])
def chargers_list_view(request):
    parsed = _parse_location_params(request.query_params)
    if isinstance(parsed, Response):
        return parsed
    lat, lng, distance_km = parsed

    plug = request.query_params.get("plug", "").strip().lower()
    pricing = request.query_params.get("pricing", "").strip().lower()
    if pricing not in ALLOWED_PRICING_FILTERS:
        return Response(
            {"detail": "Invalid pricing filter."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    if pricing in ("free", "unknown"):
        private_data = []
    else:
        qs = _visible_chargers_queryset().order_by("-rating", "id")
        if plug:
            qs = qs.filter(plug_type=plug)
        private_data = PublicChargerSerializer(qs, many=True).data

    if pricing == "private":
        public_data = []
        public_error = False
    else:
        public_data, public_error = fetch_public_chargers(lat, lng, distance_km)
        if plug:
            public_data = [
                item for item in public_data if _matches_plug(item["connections"], plug)
            ]
        if pricing in ("free", "paid", "unknown"):
            public_data = [
                item for item in public_data if item["pricing_type"] == pricing
            ]

    return Response(
        {
            "private": private_data,
            "public": public_data,
            "public_error": public_error,
        }
    )


@api_view(["GET"])
@permission_classes([AllowAny])
def charger_detail_view(request, pk: int):
    charger = get_object_or_404(_visible_chargers_queryset(), pk=pk)
    return Response(PublicChargerSerializer(charger).data)


@api_view(["GET"])
@permission_classes([AllowAny])
def charger_slots_view(request, pk: int):
    charger = get_object_or_404(_visible_chargers_queryset(), pk=pk)
    date_raw = request.query_params.get("date", "").strip()
    try:
        target_date = datetime.strptime(date_raw, "%Y-%m-%d").date()
    except ValueError:
        return Response(
            {"detail": "Provide a valid date in YYYY-MM-DD format."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    tz = timezone.get_current_timezone()
    day_start = timezone.make_aware(datetime.combine(target_date, time.min), tz)
    day_end = day_start + timedelta(days=1)

    now = timezone.now()
    bookings = charger.bookings.filter(
        Q(status=Booking.STATUS_PAID)
        | Q(status=Booking.STATUS_CREATED, expires_at__gt=now),
        start__lt=day_end,
        end__gt=day_start,
    ).order_by("start")

    busy_slots = [
        {
            "start": max(booking.start, day_start).astimezone(tz).isoformat(),
            "end": min(booking.end, day_end).astimezone(tz).isoformat(),
        }
        for booking in bookings
    ]
    return Response({"date": target_date.isoformat(), "busy_slots": busy_slots})


@api_view(["GET", "POST"])
@authentication_classes([CookieSessionAuthentication])
@permission_classes([IsAuthenticated, IsHost])
def host_chargers_view(request):
    if request.method == "GET":
        chargers = _with_busy_annotation(
            Charger.objects.filter(host=request.user).order_by("-created_at", "-id")
        )
        return Response(HostChargerSerializer(chargers, many=True).data)

    serializer = HostChargerSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    serializer.save(host=request.user, is_approved=False)
    return Response(serializer.data, status=status.HTTP_201_CREATED)


@api_view(["PATCH", "DELETE"])
@authentication_classes([CookieSessionAuthentication])
@permission_classes([IsAuthenticated, IsHost])
def host_charger_detail_view(request, pk: int):
    charger = get_object_or_404(Charger, pk=pk, host=request.user)

    if request.method == "PATCH":
        serializer = HostChargerSerializer(charger, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)

    if charger.bookings.exists():
        return Response(
            {"detail": "Chargers with bookings cannot be deleted; pause it instead."},
            status=status.HTTP_409_CONFLICT,
        )

    try:
        charger.delete()
    except ProtectedError:
        return Response(
            {"detail": "Chargers with bookings cannot be deleted; pause it instead."},
            status=status.HTTP_409_CONFLICT,
        )
    return Response(status=status.HTTP_204_NO_CONTENT)
