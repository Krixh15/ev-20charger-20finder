import logging
import math
import re

import requests
from django.conf import settings
from django.core.cache import cache

logger = logging.getLogger(__name__)

OCM_URL = "https://api.openchargemap.io/v3/poi/"
OCM_TIMEOUT_SECONDS = 8
OCM_CACHE_TTL_SECONDS = 300
OCM_MAX_RESULTS = 100

_UNKNOWN_VALUES = {"unknown", "n/a", "na", "tbd", "none", "-"}
_PRICE_UNIT_RE = re.compile(
    r"(?:₹|rs\.?|inr|\$|€|£)\s*(\d+(?:\.\d+)?)"
    r"|(\d+(?:\.\d+)?)\s*(?:/\s*(?:kwh|hr|hour|min|minute|unit|session)"
    r"|\b(?:rs\.?|inr|kwh)\b"
    r"|\bper\s+(?:kwh|hr|hour|min|minute|unit|session))",
    re.IGNORECASE,
)
_BARE_NUMBER_RE = re.compile(r"^\d+(?:\.\d+)?$")


def _is_valid_coord(value, low: float, high: float) -> bool:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    return math.isfinite(value) and low <= value <= high


def classify_pricing(usage_cost: str | None, usage_type: dict | None = None) -> str:
    if isinstance(usage_cost, str):
        text = usage_cost.strip().lower()
        if text and text not in _UNKNOWN_VALUES:
            price_matches = [
                float(m.group(1) or m.group(2)) for m in _PRICE_UNIT_RE.finditer(text)
            ]
            if not price_matches and _BARE_NUMBER_RE.match(text):
                price_matches = [float(text)]

            if any(amount > 0 for amount in price_matches):
                return "paid"
            if "paid" in text:
                return "paid"
            if "free" in text or "no cost" in text or "complimentary" in text:
                return "free"
            if price_matches and all(amount == 0 for amount in price_matches):
                return "free"

    if isinstance(usage_type, dict):
        if usage_type.get("IsPayAtLocation") is True:
            return "paid"
        if (
            usage_type.get("IsPayAtLocation") is False
            and usage_type.get("IsMembershipRequired") is False
        ):
            return "free"

    return "unknown"


def _normalize_connections(raw_connections) -> list[str]:
    if not isinstance(raw_connections, list):
        return []
    titles: list[str] = []
    seen: set[str] = set()
    for conn in raw_connections:
        if not isinstance(conn, dict):
            continue
        conn_type = conn.get("ConnectionType")
        title = conn_type.get("Title") if isinstance(conn_type, dict) else None
        if isinstance(title, str):
            cleaned = title.strip()
            if cleaned and cleaned not in seen:
                seen.add(cleaned)
                titles.append(cleaned)
    return titles


def _normalize_poi(entry) -> dict | None:
    if not isinstance(entry, dict):
        return None
    addr = entry.get("AddressInfo")
    if not isinstance(addr, dict):
        return None
    lat_val = addr.get("Latitude")
    lng_val = addr.get("Longitude")
    if not _is_valid_coord(lat_val, -90, 90) or not _is_valid_coord(lng_val, -180, 180):
        return None

    raw_cost = entry.get("UsageCost")
    usage_cost = raw_cost.strip() if isinstance(raw_cost, str) else ""
    usage_type = entry.get("UsageType")

    return {
        "id": entry.get("ID"),
        "title": (addr.get("Title") or "Public Charger").strip() or "Public Charger",
        "address": (addr.get("AddressLine1") or "").strip(),
        "town": (addr.get("Town") or "").strip(),
        "lat": float(lat_val),
        "lng": float(lng_val),
        "pricing_type": classify_pricing(usage_cost, usage_type),
        "usage_cost": usage_cost,
        "connections": _normalize_connections(entry.get("Connections")),
    }


def fetch_public_chargers(
    lat: float | None, lng: float | None, distance_km: int = 25
) -> tuple[list[dict], bool]:
    clamped_distance = max(1, min(100, int(distance_km)))
    has_coords = lat is not None and lng is not None
    if has_coords:
        if not _is_valid_coord(lat, -90, 90) or not _is_valid_coord(lng, -180, 180):
            return ([], True)
        rounded_lat = round(float(lat), 1) or 0.0
        rounded_lng = round(float(lng), 1) or 0.0
        cache_key = f"ocm:{rounded_lat}:{rounded_lng}:{clamped_distance}"
    else:
        cache_key = "ocm:IN"

    cached = cache.get(cache_key)
    if cached is not None:
        return (cached, False)

    params: dict[str, object] = {
        "output": "json",
        "countrycode": getattr(settings, "OPENCHARGE_COUNTRY", "IN") or "IN",
        "maxresults": OCM_MAX_RESULTS,
        "compact": "true",
        "verbose": "false",
    }
    if has_coords:
        params.update(
            {
                "latitude": float(lat),
                "longitude": float(lng),
                "distance": clamped_distance,
                "distanceunit": "KM",
            }
        )

    headers: dict[str, str] = {}
    api_key = getattr(settings, "OPENCHARGE_API_KEY", "")
    if api_key:
        headers["X-API-Key"] = api_key

    try:
        response = requests.get(
            OCM_URL,
            params=params,
            headers=headers,
            timeout=OCM_TIMEOUT_SECONDS,
        )
        response.raise_for_status()
        payload = response.json()
    except (requests.RequestException, ValueError) as exc:
        logger.warning("Open Charge Map fetch failed: %s", exc.__class__.__name__)
        return ([], True)

    if not isinstance(payload, list):
        logger.warning("Open Charge Map returned unexpected payload type: %s", type(payload).__name__)
        return ([], True)

    items = [item for entry in payload if (item := _normalize_poi(entry)) is not None]
    cache.set(cache_key, items, timeout=OCM_CACHE_TTL_SECONDS)
    return (items, False)
