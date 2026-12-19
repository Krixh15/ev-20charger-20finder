import os
from decimal import Decimal, InvalidOperation
from pathlib import Path

from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parent.parent.parent / ".env")

DEBUG = os.getenv("DEBUG", "True").strip().lower() == "true"

_secret_key = os.getenv("SECRET_KEY", "").strip()
_allowed_hosts_raw = os.getenv("ALLOWED_HOSTS", "").strip()
_allowed_hosts = [host.strip() for host in _allowed_hosts_raw.split(",") if host.strip()]

if not DEBUG:
    if not _secret_key:
        raise RuntimeError("SECRET_KEY environment variable is required when DEBUG is False.")
    if not _allowed_hosts or "*" in _allowed_hosts:
        raise RuntimeError(
            "Explicit ALLOWED_HOSTS environment variable is required when DEBUG is False."
        )
    SECRET_KEY = _secret_key
    ALLOWED_HOSTS = _allowed_hosts
else:
    SECRET_KEY = _secret_key or "dev-secret-key"
    ALLOWED_HOSTS = _allowed_hosts or ["127.0.0.1", "localhost"]

RAZORPAY_KEY_ID = os.getenv("RAZORPAY_KEY_ID", "")
RAZORPAY_KEY_SECRET = os.getenv("RAZORPAY_KEY_SECRET", "")
RAZORPAY_WEBHOOK_SECRET = os.getenv("RAZORPAY_WEBHOOK_SECRET", "")
OPENCHARGE_API_KEY = os.getenv("OPENCHARGE_API_KEY", "")
OPENCHARGE_COUNTRY = os.getenv("OPENCHARGE_COUNTRY", "IN").strip() or "IN"

_fee_raw = os.getenv("PLATFORM_FEE_PERCENT", "10.00").strip() or "10.00"
try:
    PLATFORM_FEE_PERCENT = Decimal(_fee_raw)
except InvalidOperation as exc:
    raise RuntimeError("PLATFORM_FEE_PERCENT must be a valid decimal number.") from exc

if (
    not PLATFORM_FEE_PERCENT.is_finite()
    or PLATFORM_FEE_PERCENT < Decimal("0")
    or PLATFORM_FEE_PERCENT > Decimal("100")
):
    raise RuntimeError("PLATFORM_FEE_PERCENT must be finite and between 0 and 100.")
