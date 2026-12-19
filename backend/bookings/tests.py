import hashlib
import hmac
import json
from datetime import timedelta
from decimal import Decimal
from unittest.mock import MagicMock, patch

from django.contrib.admin.sites import AdminSite
from django.core.exceptions import PermissionDenied, ValidationError
from django.db import connection
from django.db.models import ProtectedError
from django.test import RequestFactory, TestCase, TransactionTestCase, override_settings
from django.urls import resolve
from django.utils import timezone
from razorpay.errors import GatewayError, SignatureVerificationError
from rest_framework.test import APIClient

from accounts.models import User
from chargers.models import Charger

from .admin import BookingAdmin, WithdrawalRequestAdmin
from .models import Booking, WithdrawalRequest
from .services import (
    ConflictError,
    RAZORPAY_TIMEOUT_SECONDS,
    _get_razorpay_client,
    create_booking_atomic,
    create_withdrawal_request,
    get_host_wallet_summary,
)


@override_settings(
    PLATFORM_FEE_PERCENT=Decimal("10.00"),
    PASSWORD_HASHERS=["django.contrib.auth.hashers.MD5PasswordHasher"],
)
class BookingApiTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.host = User.objects.create_user(
            username="host@example.com",
            email="host@example.com",
            first_name="Host One",
            password="StrongPassword1!",
            role=User.ROLE_HOST,
            is_approved=True,
        )
        self.other_host = User.objects.create_user(
            username="otherhost@example.com",
            email="otherhost@example.com",
            first_name="Host Two",
            password="StrongPassword1!",
            role=User.ROLE_HOST,
            is_approved=True,
        )
        self.unapproved_host = User.objects.create_user(
            username="pendinghost@example.com",
            email="pendinghost@example.com",
            first_name="Pending Host",
            password="StrongPassword1!",
            role=User.ROLE_HOST,
            is_approved=False,
        )
        self.inactive_host = User.objects.create_user(
            username="inactivehost@example.com",
            email="inactivehost@example.com",
            first_name="Inactive Host",
            password="StrongPassword1!",
            role=User.ROLE_HOST,
            is_approved=True,
            is_active=False,
        )
        self.driver = User.objects.create_user(
            username="driver@example.com",
            email="driver@example.com",
            first_name="Driver One",
            password="StrongPassword1!",
            role=User.ROLE_DRIVER,
            is_approved=True,
        )
        self.other_driver = User.objects.create_user(
            username="driver2@example.com",
            email="driver2@example.com",
            first_name="Driver Two",
            password="StrongPassword1!",
            role=User.ROLE_DRIVER,
            is_approved=True,
        )
        self.admin = User.objects.create_user(
            username="admin@example.com",
            email="admin@example.com",
            first_name="Admin User",
            password="StrongPassword1!",
            role=User.ROLE_ADMIN,
            is_approved=True,
            is_staff=True,
        )
        self.charger = Charger.objects.create(
            host=self.host,
            title="Indiranagar Wallbox",
            address="100 Feet Rd, Bengaluru",
            lat=12.9716,
            lng=77.5946,
            plug_type="type2",
            price_per_hour=Decimal("120.00"),
            is_active=True,
            is_approved=True,
        )

    def _window(self, start_offset_minutes=60, duration_minutes=120):
        start = timezone.now().replace(second=0, microsecond=0) + timedelta(
            minutes=start_offset_minutes
        )
        end = start + timedelta(minutes=duration_minutes)
        return start, end

    def test_server_ignores_client_amount_and_computes_fee_split(self):
        self.client.force_login(self.driver)
        start, end = self._window(start_offset_minutes=60, duration_minutes=120)
        before = timezone.now()

        res = self.client.post(
            "/api/bookings/",
            {
                "charger_id": self.charger.id,
                "start": start.isoformat(),
                "end": end.isoformat(),
                "amount": "1.00",
                "platform_fee": "0.00",
                "host_earning": "999.00",
                "status": Booking.STATUS_PAID,
            },
            format="json",
        )
        after = timezone.now()

        self.assertEqual(res.status_code, 201, res.data)
        payload = res.data["booking"]
        self.assertEqual(payload["amount"], "240.00")
        self.assertEqual(payload["platform_fee"], "24.00")
        self.assertEqual(payload["host_earning"], "216.00")
        self.assertEqual(payload["status"], Booking.STATUS_CREATED)
        self.assertEqual(payload["refund_status"], Booking.REFUND_NONE)
        self.assertEqual(payload["razorpay_refund_id"], "")

        booking = Booking.objects.get(pk=payload["id"])
        self.assertEqual(booking.driver, self.driver)
        self.assertEqual(booking.charger, self.charger)
        self.assertEqual(booking.amount, Decimal("240.00"))
        self.assertEqual(booking.platform_fee, Decimal("24.00"))
        self.assertEqual(booking.host_earning, Decimal("216.00"))
        self.assertIsNotNone(booking.expires_at)
        self.assertGreaterEqual(booking.expires_at, before + timedelta(minutes=15))
        self.assertLessEqual(booking.expires_at, after + timedelta(minutes=15))

    def test_fee_split_uses_round_half_up_and_preserves_total(self):
        odd_charger = Charger.objects.create(
            host=self.host,
            title="Half Hour Odd Charger",
            plug_type="ccs",
            price_per_hour=Decimal("50.01"),
            is_active=True,
            is_approved=True,
        )
        start, end = self._window(start_offset_minutes=60, duration_minutes=30)

        booking = create_booking_atomic(self.driver, odd_charger.id, start, end)

        # 0.5h * 50.01 = 25.005 -> 25.01; 10% = 2.501 -> 2.50; host = 22.51
        self.assertEqual(booking.amount, Decimal("25.01"))
        self.assertEqual(booking.platform_fee, Decimal("2.50"))
        self.assertEqual(booking.host_earning, Decimal("22.51"))
        self.assertEqual(booking.platform_fee + booking.host_earning, booking.amount)

        # 40m (2400s) * 100.05 / 3600 = 66.70 exact (multiply before dividing to avoid drift)
        drift_charger = Charger.objects.create(
            host=self.host,
            title="Drift Free Charger",
            plug_type="type2",
            price_per_hour=Decimal("100.05"),
            is_active=True,
            is_approved=True,
        )
        s3, e3 = self._window(start_offset_minutes=240, duration_minutes=40)
        booking3 = create_booking_atomic(self.driver, drift_charger.id, s3, e3)
        self.assertEqual(booking3.amount, Decimal("66.70"))
        self.assertEqual(booking3.platform_fee, Decimal("6.67"))
        self.assertEqual(booking3.host_earning, Decimal("60.03"))

    def test_booking_rejects_unapproved_paused_self_or_short_slots(self):
        unapproved = Charger.objects.create(
            host=self.host,
            title="Unapproved",
            price_per_hour=Decimal("100.00"),
            is_active=True,
            is_approved=False,
        )
        paused = Charger.objects.create(
            host=self.host,
            title="Paused",
            price_per_hour=Decimal("100.00"),
            is_active=False,
            is_approved=True,
        )
        unapproved_host_charger = Charger.objects.create(
            host=self.unapproved_host,
            title="Pending Host Charger",
            price_per_hour=Decimal("100.00"),
            is_active=True,
            is_approved=True,
        )
        inactive_host_charger = Charger.objects.create(
            host=self.inactive_host,
            title="Inactive Host Charger",
            price_per_hour=Decimal("100.00"),
            is_active=True,
            is_approved=True,
        )
        start, end = self._window(start_offset_minutes=60, duration_minutes=60)

        self.client.force_login(self.driver)
        for bad_id in (
            unapproved.id,
            paused.id,
            unapproved_host_charger.id,
            inactive_host_charger.id,
            999999,
            10**25,
        ):
            res = self.client.post(
                "/api/bookings/",
                {"charger_id": bad_id, "start": start.isoformat(), "end": end.isoformat()},
                format="json",
            )
            self.assertEqual(res.status_code, 400, f"Expected 400 for charger {bad_id}, got {res.status_code}")

        # Host booking own charger -> 400
        self.client.force_login(self.host)
        res_self = self.client.post(
            "/api/bookings/",
            {"charger_id": self.charger.id, "start": start.isoformat(), "end": end.isoformat()},
            format="json",
        )
        self.assertEqual(res_self.status_code, 400)

        # Short (15m), overlong (25h), past, and inverted windows -> 400
        self.client.force_login(self.driver)
        short_start, short_end = self._window(start_offset_minutes=60, duration_minutes=15)
        long_start, long_end = self._window(start_offset_minutes=60, duration_minutes=25 * 60)
        past_start = timezone.now() - timedelta(minutes=10)
        past_end = past_start + timedelta(hours=1)
        for s, e in (
            (short_start, short_end),
            (long_start, long_end),
            (past_start, past_end),
            (end, start),
            (start, start),
        ):
            res = self.client.post(
                "/api/bookings/",
                {"charger_id": self.charger.id, "start": s.isoformat(), "end": e.isoformat()},
                format="json",
            )
            self.assertEqual(res.status_code, 400)

        # Naive datetimes rejected by service layer
        naive_start = timezone.now().replace(tzinfo=None) + timedelta(hours=2)
        naive_end = naive_start + timedelta(hours=1)
        with self.assertRaises(ValidationError):
            create_booking_atomic(self.driver, self.charger.id, naive_start, naive_end)

    def test_expired_unpaid_booking_does_not_block_new_booking(self):
        now = timezone.now()
        start, end = self._window(start_offset_minutes=60, duration_minutes=120)

        # Expired hold
        Booking.objects.create(
            driver=self.other_driver,
            charger=self.charger,
            start=start,
            end=end,
            amount=Decimal("240.00"),
            status=Booking.STATUS_CREATED,
            expires_at=now - timedelta(minutes=1),
        )
        # Legacy created booking with no expires_at
        Booking.objects.create(
            driver=self.other_driver,
            charger=self.charger,
            start=start,
            end=end,
            amount=Decimal("240.00"),
            status=Booking.STATUS_CREATED,
            expires_at=None,
        )
        # Cancelled booking
        Booking.objects.create(
            driver=self.other_driver,
            charger=self.charger,
            start=start,
            end=end,
            amount=Decimal("240.00"),
            status=Booking.STATUS_CANCELLED,
        )

        self.client.force_login(self.driver)
        res = self.client.post(
            "/api/bookings/",
            {"charger_id": self.charger.id, "start": start.isoformat(), "end": end.isoformat()},
            format="json",
        )
        self.assertEqual(res.status_code, 201, res.data)

        # Adjacent slot starting exactly when the previous ends is allowed
        res_adj = self.client.post(
            "/api/bookings/",
            {
                "charger_id": self.charger.id,
                "start": end.isoformat(),
                "end": (end + timedelta(hours=1)).isoformat(),
            },
            format="json",
        )
        self.assertEqual(res_adj.status_code, 201, res_adj.data)

    def test_overlapping_paid_or_unexpired_hold_returns_conflict(self):
        now = timezone.now()
        start, end = self._window(start_offset_minutes=120, duration_minutes=120)
        Booking.objects.create(
            driver=self.other_driver,
            charger=self.charger,
            start=start,
            end=end,
            amount=Decimal("240.00"),
            status=Booking.STATUS_PAID,
        )

        self.client.force_login(self.driver)
        res_paid = self.client.post(
            "/api/bookings/",
            {
                "charger_id": self.charger.id,
                "start": (start + timedelta(minutes=30)).isoformat(),
                "end": (end + timedelta(minutes=30)).isoformat(),
            },
            format="json",
        )
        self.assertEqual(res_paid.status_code, 409)
        self.assertIn("detail", res_paid.data)

        hold_start, hold_end = self._window(start_offset_minutes=360, duration_minutes=60)
        Booking.objects.create(
            driver=self.other_driver,
            charger=self.charger,
            start=hold_start,
            end=hold_end,
            amount=Decimal("120.00"),
            status=Booking.STATUS_CREATED,
            expires_at=now + timedelta(minutes=10),
        )
        res_hold = self.client.post(
            "/api/bookings/",
            {
                "charger_id": self.charger.id,
                "start": hold_start.isoformat(),
                "end": hold_end.isoformat(),
            },
            format="json",
        )
        self.assertEqual(res_hold.status_code, 409)
        self.assertIn("detail", res_hold.data)

    def test_bookings_auth_and_host_scope(self):
        other_charger = Charger.objects.create(
            host=self.other_host,
            title="Other Host Charger",
            price_per_hour=Decimal("80.00"),
            is_active=True,
            is_approved=True,
        )
        start, end = self._window(start_offset_minutes=60, duration_minutes=60)
        b_driver = Booking.objects.create(
            driver=self.driver,
            charger=self.charger,
            start=start,
            end=end,
            amount=Decimal("120.00"),
            status=Booking.STATUS_PAID,
        )
        b_other_driver = Booking.objects.create(
            driver=self.other_driver,
            charger=other_charger,
            start=start,
            end=end,
            amount=Decimal("80.00"),
            status=Booking.STATUS_PAID,
        )

        # Unauthenticated -> 401
        self.assertEqual(self.client.get("/api/bookings/").status_code, 401)
        self.assertEqual(self.client.post("/api/bookings/", {}, format="json").status_code, 401)

        # Driver sees only own bookings; cannot use scope=host
        self.client.force_login(self.driver)
        res_driver = self.client.get("/api/bookings/")
        self.assertEqual(res_driver.status_code, 200)
        self.assertEqual([b["id"] for b in res_driver.data], [b_driver.id])
        self.assertEqual(self.client.get("/api/bookings/?scope=host").status_code, 403)
        self.assertEqual(self.client.get("/api/bookings/?scope=invalid").status_code, 400)

        # Admin cannot use scope=host
        self.client.force_login(self.admin)
        self.assertEqual(self.client.get("/api/bookings/?scope=host").status_code, 403)

        # Host sees only bookings on own chargers
        self.client.force_login(self.host)
        res_host = self.client.get("/api/bookings/?scope=host")
        self.assertEqual(res_host.status_code, 200)
        self.assertEqual([b["id"] for b in res_host.data], [b_driver.id])
        self.assertNotIn(b_other_driver.id, [b["id"] for b in res_host.data])

    def test_legacy_bookings_routes_removed(self):
        self.client.force_login(self.driver)
        self.assertEqual(resolve("/bookings/").url_name, "spa_index")
        self.assertEqual(resolve("/bookings/payment-callback/").url_name, "spa_index")
        self.assertEqual(self.client.post("/bookings/payment-callback/", {}).status_code, 405)

    def test_booking_charger_fk_protects_deletion(self):
        start, end = self._window(start_offset_minutes=60, duration_minutes=60)
        Booking.objects.create(
            driver=self.driver,
            charger=self.charger,
            start=start,
            end=end,
            amount=Decimal("120.00"),
            status=Booking.STATUS_CREATED,
            expires_at=timezone.now() + timedelta(minutes=15),
        )
        with self.assertRaises(ProtectedError):
            self.charger.delete()


@override_settings(
    PLATFORM_FEE_PERCENT=Decimal("10.00"),
    PASSWORD_HASHERS=["django.contrib.auth.hashers.MD5PasswordHasher"],
)
class BookingAtomicityTests(TransactionTestCase):
    def setUp(self):
        self.host = User.objects.create_user(
            username="host@example.com",
            email="host@example.com",
            password="StrongPassword1!",
            role=User.ROLE_HOST,
            is_approved=True,
        )
        self.driver1 = User.objects.create_user(
            username="driver1@example.com",
            email="driver1@example.com",
            password="StrongPassword1!",
            role=User.ROLE_DRIVER,
            is_approved=True,
        )
        self.driver2 = User.objects.create_user(
            username="driver2@example.com",
            email="driver2@example.com",
            password="StrongPassword1!",
            role=User.ROLE_DRIVER,
            is_approved=True,
        )
        self.charger = Charger.objects.create(
            host=self.host,
            title="Atomic Charger",
            price_per_hour=Decimal("100.00"),
            is_active=True,
            is_approved=True,
        )

    def test_concurrent_booking_allows_only_one(self):
        start = timezone.now().replace(second=0, microsecond=0) + timedelta(hours=2)
        end = start + timedelta(hours=1)

        lock_calls = []
        original_sfu = Charger.objects.select_for_update

        def spy_sfu(*args, **kwargs):
            lock_calls.append(connection.in_atomic_block)
            return original_sfu(*args, **kwargs)

        outcomes = []
        with patch.object(Charger.objects, "select_for_update", side_effect=spy_sfu):
            for driver in (self.driver1, self.driver2):
                try:
                    booking = create_booking_atomic(driver, self.charger.id, start, end)
                    outcomes.append(("ok", booking.id))
                except ConflictError:
                    outcomes.append(("conflict", None))

        self.assertEqual(lock_calls, [True, True])
        self.assertEqual([o[0] for o in outcomes], ["ok", "conflict"])
        self.assertEqual(Booking.objects.filter(charger=self.charger).count(), 1)


@override_settings(
    DEBUG=False,
    RAZORPAY_KEY_ID="rzp_test_key123",
    RAZORPAY_KEY_SECRET="rzp_test_secret456",
    RAZORPAY_WEBHOOK_SECRET="whsec_test_789",
    PLATFORM_FEE_PERCENT=Decimal("10.00"),
    PASSWORD_HASHERS=["django.contrib.auth.hashers.MD5PasswordHasher"],
    SECURE_SSL_REDIRECT=False,
)
class BookingPaymentAndCancellationTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.host = User.objects.create_user(
            username="host@example.com",
            email="host@example.com",
            password="StrongPassword1!",
            role=User.ROLE_HOST,
            is_approved=True,
        )
        self.driver = User.objects.create_user(
            username="driver@example.com",
            email="driver@example.com",
            password="StrongPassword1!",
            role=User.ROLE_DRIVER,
            is_approved=True,
        )
        self.other_driver = User.objects.create_user(
            username="driver2@example.com",
            email="driver2@example.com",
            password="StrongPassword1!",
            role=User.ROLE_DRIVER,
            is_approved=True,
        )
        self.admin = User.objects.create_user(
            username="admin@example.com",
            email="admin@example.com",
            password="StrongPassword1!",
            role=User.ROLE_ADMIN,
            is_approved=True,
            is_staff=True,
        )
        self.charger = Charger.objects.create(
            host=self.host,
            title="Koramangala Fast Charger",
            plug_type="ccs",
            price_per_hour=Decimal("100.00"),
            is_active=True,
            is_approved=True,
        )

    def _create_booking(
        self,
        driver=None,
        start_offset_minutes=120,
        duration_minutes=60,
        amount=Decimal("100.00"),
        status=Booking.STATUS_CREATED,
        expires_offset_minutes=15,
        order_id="order_test_1",
        payment_id="",
        refund_status=Booking.REFUND_NONE,
    ):
        now = timezone.now()
        start = now.replace(second=0, microsecond=0) + timedelta(minutes=start_offset_minutes)
        end = start + timedelta(minutes=duration_minutes)
        expires_at = (
            now + timedelta(minutes=expires_offset_minutes)
            if expires_offset_minutes is not None
            else None
        )
        return Booking.objects.create(
            driver=driver or self.driver,
            charger=self.charger,
            start=start,
            end=end,
            amount=amount,
            platform_fee=Decimal("0.00"),
            host_earning=amount,
            status=status,
            expires_at=expires_at,
            razorpay_order_id=order_id,
            razorpay_payment_id=payment_id,
            refund_status=refund_status,
        )

    def _sign_webhook(self, raw_body: bytes, secret: str = "whsec_test_789") -> str:
        return hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()

    def _sign_payment(self, order_id: str, payment_id: str, secret: str = "rzp_test_secret456") -> str:
        msg = f"{order_id}|{payment_id}".encode("utf-8")
        return hmac.new(secret.encode("utf-8"), msg, hashlib.sha256).hexdigest()

    def test_confirm_payment_rejects_unauthenticated_wrong_user_or_bad_signature(self):
        booking = self._create_booking(order_id="order_sig_1")

        # Unauthenticated -> 401
        res_unauth = self.client.post(
            f"/api/bookings/{booking.id}/confirm-payment/",
            {
                "razorpay_payment_id": "pay_1",
                "razorpay_order_id": "order_sig_1",
                "razorpay_signature": "bad",
            },
            format="json",
        )
        self.assertEqual(res_unauth.status_code, 401)

        # Wrong user -> 403 or 404
        self.client.force_login(self.other_driver)
        res_wrong = self.client.post(
            f"/api/bookings/{booking.id}/confirm-payment/",
            {
                "razorpay_payment_id": "pay_1",
                "razorpay_order_id": "order_sig_1",
                "razorpay_signature": self._sign_payment("order_sig_1", "pay_1"),
            },
            format="json",
        )
        self.assertIn(res_wrong.status_code, (403, 404))

        # Owner with mismatched order_id -> 400
        self.client.force_login(self.driver)
        res_order_mismatch = self.client.post(
            f"/api/bookings/{booking.id}/confirm-payment/",
            {
                "razorpay_payment_id": "pay_1",
                "razorpay_order_id": "order_other",
                "razorpay_signature": self._sign_payment("order_other", "pay_1"),
            },
            format="json",
        )
        self.assertEqual(res_order_mismatch.status_code, 400)

        # Owner with invalid signature -> 400
        mock_client = MagicMock()
        mock_client.utility.verify_payment_signature.side_effect = SignatureVerificationError(
            "bad sig"
        )
        with patch("bookings.services._get_razorpay_client", return_value=mock_client):
            res_bad_sig = self.client.post(
                f"/api/bookings/{booking.id}/confirm-payment/",
                {
                    "razorpay_payment_id": "pay_1",
                    "razorpay_order_id": "order_sig_1",
                    "razorpay_signature": "forged",
                },
                format="json",
            )
        self.assertEqual(res_bad_sig.status_code, 400)
        booking.refresh_from_db()
        self.assertEqual(booking.status, Booking.STATUS_CREATED)
        self.assertEqual(booking.razorpay_payment_id, "")

        # Owner with valid signature -> 200 and PAID
        good_sig = self._sign_payment("order_sig_1", "pay_valid_1")
        res_ok = self.client.post(
            f"/api/bookings/{booking.id}/confirm-payment/",
            {
                "razorpay_payment_id": "pay_valid_1",
                "razorpay_order_id": "order_sig_1",
                "razorpay_signature": good_sig,
            },
            format="json",
        )
        self.assertEqual(res_ok.status_code, 200, res_ok.data)
        booking.refresh_from_db()
        self.assertEqual(booking.status, Booking.STATUS_PAID)
        self.assertEqual(booking.razorpay_payment_id, "pay_valid_1")

        # Replaying with forged signature on an already-PAID booking still fails
        res_replay_bad = self.client.post(
            f"/api/bookings/{booking.id}/confirm-payment/",
            {
                "razorpay_payment_id": "pay_valid_1",
                "razorpay_order_id": "order_sig_1",
                "razorpay_signature": "forged",
            },
            format="json",
        )
        self.assertEqual(res_replay_bad.status_code, 400)

        # Replaying with valid signature and same payment_id is idempotent (200)
        res_replay_ok = self.client.post(
            f"/api/bookings/{booking.id}/confirm-payment/",
            {
                "razorpay_payment_id": "pay_valid_1",
                "razorpay_order_id": "order_sig_1",
                "razorpay_signature": good_sig,
            },
            format="json",
        )
        self.assertEqual(res_replay_ok.status_code, 200)

    def test_create_order_rejects_already_paid_booking_and_uses_decimal_paise(self):
        self.client.force_login(self.driver)
        booking = self._create_booking(amount=Decimal("19.99"), order_id="")

        mock_client = MagicMock()
        mock_client.order.create.return_value = {"id": "order_rzp_1999"}
        with patch("bookings.services._get_razorpay_client", return_value=mock_client):
            res = self.client.post(f"/api/bookings/{booking.id}/create-order/", {}, format="json")

        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(res.data["order_id"], "order_rzp_1999")
        self.assertEqual(res.data["amount_paise"], 1999)
        self.assertEqual(res.data["key_id"], "rzp_test_key123")
        self.assertFalse(res.data["dummy_mode"])
        mock_client.order.create.assert_called_once()
        created_payload = mock_client.order.create.call_args[0][0]
        self.assertEqual(created_payload["amount"], 1999)
        self.assertEqual(created_payload["currency"], "INR")

        # Calling create-order again reuses the saved order without calling Razorpay again
        mock_client.order.create.reset_mock()
        with patch("bookings.services._get_razorpay_client", return_value=mock_client):
            res_reuse = self.client.post(
                f"/api/bookings/{booking.id}/create-order/", {}, format="json"
            )
        self.assertEqual(res_reuse.status_code, 200)
        self.assertEqual(res_reuse.data["order_id"], "order_rzp_1999")
        mock_client.order.create.assert_not_called()

        # Paid, cancelled, completed, and expired CREATED bookings -> 400
        for kwargs in (
            {"status": Booking.STATUS_PAID, "order_id": "order_paid"},
            {"status": Booking.STATUS_CANCELLED, "order_id": "order_cancelled"},
            {"status": Booking.STATUS_COMPLETED, "order_id": "order_completed"},
            {"status": Booking.STATUS_CREATED, "expires_offset_minutes": -1, "order_id": "order_exp"},
            {"status": Booking.STATUS_CREATED, "expires_offset_minutes": None, "order_id": "order_noexp"},
        ):
            b = self._create_booking(**kwargs)
            r = self.client.post(f"/api/bookings/{b.id}/create-order/", {}, format="json")
            self.assertEqual(r.status_code, 400, f"Expected 400 for {kwargs}, got {r.status_code}")

    @override_settings(DEBUG=True, RAZORPAY_KEY_ID="", RAZORPAY_KEY_SECRET="")
    def test_dummy_mode_only_when_debug_true_and_keys_empty(self):
        self.client.force_login(self.driver)
        booking = self._create_booking(amount=Decimal("50.00"), order_id="")
        res = self.client.post(f"/api/bookings/{booking.id}/create-order/", {}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertTrue(res.data["dummy_mode"])
        self.assertEqual(res.data["amount_paise"], 5000)
        self.assertEqual(res.data["key_id"], "")
        self.assertTrue(res.data["order_id"].startswith("order_dummy_"))

        # Confirm dummy payment succeeds in DEBUG=True with empty keys
        res_confirm = self.client.post(
            f"/api/bookings/{booking.id}/confirm-payment/",
            {
                "razorpay_payment_id": "pay_dummy_1",
                "razorpay_order_id": res.data["order_id"],
                "razorpay_signature": "",
            },
            format="json",
        )
        self.assertEqual(res_confirm.status_code, 200, res_confirm.data)
        booking.refresh_from_db()
        self.assertEqual(booking.status, Booking.STATUS_PAID)

        # In DEBUG=False with empty keys -> 503 configuration error
        booking2 = self._create_booking(start_offset_minutes=240, amount=Decimal("50.00"), order_id="")
        with override_settings(DEBUG=False, RAZORPAY_KEY_ID="", RAZORPAY_KEY_SECRET=""):
            res_prod = self.client.post(
                f"/api/bookings/{booking2.id}/create-order/", {}, format="json"
            )
        self.assertEqual(res_prod.status_code, 503)

    def test_create_order_logs_exception_on_gateway_failure_and_sets_timeout(self):
        client = _get_razorpay_client()
        with patch("requests.Session.request", return_value=MagicMock()) as mock_request:
            client.session.post("https://api.razorpay.com/v1/orders", data="{}")
        self.assertEqual(mock_request.call_args.kwargs.get("timeout"), RAZORPAY_TIMEOUT_SECONDS)

        self.client.force_login(self.driver)
        booking = self._create_booking(amount=Decimal("50.00"), order_id="")
        mock_client = MagicMock()
        mock_client.order.create.side_effect = GatewayError("gateway down")
        with (
            patch("bookings.services._get_razorpay_client", return_value=mock_client),
            self.assertLogs("bookings.views", level="ERROR") as log_ctx,
        ):
            res = self.client.post(f"/api/bookings/{booking.id}/create-order/", {}, format="json")

        self.assertEqual(res.status_code, 502)
        self.assertTrue(
            any(f"Razorpay order creation failed for booking {booking.pk}" in m for m in log_ctx.output),
            log_ctx.output,
        )

    def test_expired_hold_taken_by_other_driver_requests_refund(self):
        # Booking A hold expires -> driver B creates PAID booking -> driver A payment arrives
        booking_a = self._create_booking(
            driver=self.driver,
            start_offset_minutes=180,
            duration_minutes=60,
            expires_offset_minutes=-5,
            order_id="order_driver_a",
        )
        Booking.objects.create(
            driver=self.other_driver,
            charger=self.charger,
            start=booking_a.start,
            end=booking_a.end,
            amount=Decimal("100.00"),
            status=Booking.STATUS_PAID,
            razorpay_order_id="order_driver_b",
            razorpay_payment_id="pay_driver_b",
        )

        self.client.force_login(self.driver)
        sig_a = self._sign_payment("order_driver_a", "pay_late_a")
        res = self.client.post(
            f"/api/bookings/{booking_a.id}/confirm-payment/",
            {
                "razorpay_payment_id": "pay_late_a",
                "razorpay_order_id": "order_driver_a",
                "razorpay_signature": sig_a,
            },
            format="json",
        )
        self.assertEqual(res.status_code, 409, res.data)
        booking_a.refresh_from_db()
        self.assertEqual(booking_a.status, Booking.STATUS_CANCELLED)
        self.assertEqual(booking_a.refund_status, Booking.REFUND_REQUESTED)
        self.assertEqual(booking_a.razorpay_payment_id, "pay_late_a")

    def test_cancel_before_one_hour_requests_refund_and_within_one_hour_rejected(self):
        far_booking = self._create_booking(
            start_offset_minutes=120,
            status=Booking.STATUS_PAID,
            payment_id="pay_far",
        )
        near_booking = self._create_booking(
            start_offset_minutes=30,
            status=Booking.STATUS_PAID,
            order_id="order_near",
            payment_id="pay_near",
        )
        unpaid_booking = self._create_booking(
            start_offset_minutes=180,
            status=Booking.STATUS_CREATED,
            order_id="order_unpaid",
        )

        # Wrong user cannot cancel
        self.client.force_login(self.other_driver)
        res_other = self.client.post(f"/api/bookings/{far_booking.id}/cancel/", {}, format="json")
        self.assertIn(res_other.status_code, (403, 404))

        # Owner cancels >1h before start -> 200 cancelled + refund requested
        self.client.force_login(self.driver)
        res_far = self.client.post(f"/api/bookings/{far_booking.id}/cancel/", {}, format="json")
        self.assertEqual(res_far.status_code, 200, res_far.data)
        far_booking.refresh_from_db()
        self.assertEqual(far_booking.status, Booking.STATUS_CANCELLED)
        self.assertEqual(far_booking.refund_status, Booking.REFUND_REQUESTED)

        # Within 1h -> 400
        res_near = self.client.post(f"/api/bookings/{near_booking.id}/cancel/", {}, format="json")
        self.assertEqual(res_near.status_code, 400)
        near_booking.refresh_from_db()
        self.assertEqual(near_booking.status, Booking.STATUS_PAID)

        # Unpaid -> 400
        res_unpaid = self.client.post(
            f"/api/bookings/{unpaid_booking.id}/cancel/", {}, format="json"
        )
        self.assertEqual(res_unpaid.status_code, 400)

    def test_razorpay_webhook_marks_paid_idempotently(self):
        booking = self._create_booking(order_id="order_wh_1", payment_id="")
        body = json.dumps(
            {
                "event": "payment.captured",
                "payload": {
                    "payment": {
                        "entity": {
                            "id": "pay_wh_1",
                            "order_id": "order_wh_1",
                            "notes": {"booking_id": str(booking.id)},
                        }
                    }
                },
            }
        ).encode("utf-8")

        # Invalid signature -> 403
        res_bad = self.client.post(
            "/api/webhooks/razorpay/",
            data=body,
            content_type="application/json",
            HTTP_X_RAZORPAY_SIGNATURE="invalid",
        )
        self.assertEqual(res_bad.status_code, 403)
        booking.refresh_from_db()
        self.assertEqual(booking.status, Booking.STATUS_CREATED)

        # Missing webhook secret -> 403
        valid_sig = self._sign_webhook(body)
        with override_settings(RAZORPAY_WEBHOOK_SECRET=""):
            res_nosecret = self.client.post(
                "/api/webhooks/razorpay/",
                data=body,
                content_type="application/json",
                HTTP_X_RAZORPAY_SIGNATURE=valid_sig,
            )
        self.assertEqual(res_nosecret.status_code, 403)

        # Valid signature marks PAID
        res_ok = self.client.post(
            "/api/webhooks/razorpay/",
            data=body,
            content_type="application/json",
            HTTP_X_RAZORPAY_SIGNATURE=valid_sig,
        )
        self.assertEqual(res_ok.status_code, 200)
        booking.refresh_from_db()
        self.assertEqual(booking.status, Booking.STATUS_PAID)
        self.assertEqual(booking.razorpay_payment_id, "pay_wh_1")

        # Replay returns 200 idempotently
        res_replay = self.client.post(
            "/api/webhooks/razorpay/",
            data=body,
            content_type="application/json",
            HTTP_X_RAZORPAY_SIGNATURE=valid_sig,
        )
        self.assertEqual(res_replay.status_code, 200)
        booking.refresh_from_db()
        self.assertEqual(booking.status, Booking.STATUS_PAID)
        self.assertEqual(booking.razorpay_payment_id, "pay_wh_1")

        # Fallback lookup by notes.booking_id when order_id not yet saved
        booking2 = self._create_booking(start_offset_minutes=240, order_id="", payment_id="")
        body2 = json.dumps(
            {
                "event": "payment.captured",
                "payload": {
                    "payment": {
                        "entity": {
                            "id": "pay_wh_2",
                            "order_id": "order_wh_2",
                            "notes": {"booking_id": str(booking2.id)},
                        }
                    }
                },
            }
        ).encode("utf-8")
        res_notes = self.client.post(
            "/api/webhooks/razorpay/",
            data=body2,
            content_type="application/json",
            HTTP_X_RAZORPAY_SIGNATURE=self._sign_webhook(body2),
        )
        self.assertEqual(res_notes.status_code, 200)
        booking2.refresh_from_db()
        self.assertEqual(booking2.status, Booking.STATUS_PAID)
        self.assertEqual(booking2.razorpay_order_id, "order_wh_2")
        self.assertEqual(booking2.razorpay_payment_id, "pay_wh_2")

    def test_booking_admin_mark_refunded_action(self):
        requested = self._create_booking(
            status=Booking.STATUS_CANCELLED,
            refund_status=Booking.REFUND_REQUESTED,
        )
        untouched = self._create_booking(
            start_offset_minutes=240,
            status=Booking.STATUS_PAID,
            refund_status=Booking.REFUND_NONE,
            order_id="order_admin_2",
        )
        model_admin = BookingAdmin(Booking, AdminSite())
        request = RequestFactory().post("/admin/bookings/booking/")
        request.user = self.admin
        with patch.object(model_admin, "message_user"):
            model_admin.mark_refunded(request, Booking.objects.filter(pk__in=[requested.pk, untouched.pk]))

        requested.refresh_from_db()
        untouched.refresh_from_db()
        self.assertEqual(requested.refund_status, Booking.REFUND_REFUNDED)
        self.assertEqual(untouched.refund_status, Booking.REFUND_NONE)

    def test_confirm_payment_rejects_unexpired_overlap_unconditionally(self):
        # Simulate an admin/dev-created overlap where booking_a hold has NOT expired yet
        booking_a = self._create_booking(
            driver=self.driver,
            start_offset_minutes=180,
            duration_minutes=60,
            expires_offset_minutes=10,
            order_id="order_unexp_overlap",
        )
        paid_b = Booking.objects.create(
            driver=self.other_driver,
            charger=self.charger,
            start=booking_a.start,
            end=booking_a.end,
            amount=Decimal("100.00"),
            status=Booking.STATUS_PAID,
            razorpay_order_id="order_paid_existing",
            razorpay_payment_id="pay_paid_existing",
        )

        self.client.force_login(self.driver)
        sig_a = self._sign_payment("order_unexp_overlap", "pay_unexp_a")
        res = self.client.post(
            f"/api/bookings/{booking_a.id}/confirm-payment/",
            {
                "razorpay_payment_id": "pay_unexp_a",
                "razorpay_order_id": "order_unexp_overlap",
                "razorpay_signature": sig_a,
            },
            format="json",
        )
        self.assertEqual(res.status_code, 409, res.data)
        booking_a.refresh_from_db()
        paid_b.refresh_from_db()
        self.assertEqual(booking_a.status, Booking.STATUS_CANCELLED)
        self.assertEqual(booking_a.refund_status, Booking.REFUND_REQUESTED)
        self.assertEqual(booking_a.razorpay_payment_id, "pay_unexp_a")
        self.assertEqual(paid_b.status, Booking.STATUS_PAID)

    def test_razorpay_webhook_rejects_non_ascii_signature_cleanly(self):
        body = json.dumps({"event": "payment.captured", "payload": {}}).encode("utf-8")
        res = self.client.post(
            "/api/webhooks/razorpay/",
            data=body,
            content_type="application/json",
            HTTP_X_RAZORPAY_SIGNATURE="bad_sig_é✓",
        )
        self.assertEqual(res.status_code, 403)


@override_settings(
    PLATFORM_FEE_PERCENT=Decimal("10.00"),
    PASSWORD_HASHERS=["django.contrib.auth.hashers.MD5PasswordHasher"],
)
class HostWalletAndWithdrawalTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.host = User.objects.create_user(
            username="host@example.com",
            email="host@example.com",
            password="StrongPassword1!",
            role=User.ROLE_HOST,
            is_approved=True,
        )
        self.other_host = User.objects.create_user(
            username="otherhost@example.com",
            email="otherhost@example.com",
            password="StrongPassword1!",
            role=User.ROLE_HOST,
            is_approved=True,
        )
        self.driver = User.objects.create_user(
            username="driver@example.com",
            email="driver@example.com",
            password="StrongPassword1!",
            role=User.ROLE_DRIVER,
            is_approved=True,
        )
        self.admin = User.objects.create_user(
            username="admin@example.com",
            email="admin@example.com",
            password="StrongPassword1!",
            role=User.ROLE_ADMIN,
            is_approved=True,
            is_staff=True,
        )
        self.charger = Charger.objects.create(
            host=self.host,
            title="HSR Wallet Charger",
            plug_type="type2",
            price_per_hour=Decimal("100.00"),
            is_active=True,
            is_approved=True,
        )
        self.other_charger = Charger.objects.create(
            host=self.other_host,
            title="Other Host Wallet Charger",
            plug_type="ccs",
            price_per_hour=Decimal("150.00"),
            is_active=True,
            is_approved=True,
        )

    def _create_booking(
        self,
        charger=None,
        end_offset_hours=-1,
        duration_hours=1,
        amount=Decimal("100.00"),
        platform_fee=Decimal("10.00"),
        host_earning=Decimal("90.00"),
        status=Booking.STATUS_PAID,
    ):
        end = timezone.now().replace(second=0, microsecond=0) + timedelta(
            hours=end_offset_hours
        )
        start = end - timedelta(hours=duration_hours)
        return Booking.objects.create(
            driver=self.driver,
            charger=charger or self.charger,
            start=start,
            end=end,
            amount=amount,
            platform_fee=platform_fee,
            host_earning=host_earning,
            status=status,
        )

    def test_withdrawal_excludes_pending_future_bookings_and_prevents_overdraw(self):
        # Paid booking ending in +2h -> pending_balance=90.00, withdrawable_balance=0.00
        self._create_booking(
            end_offset_hours=2,
            amount=Decimal("100.00"),
            platform_fee=Decimal("10.00"),
            host_earning=Decimal("90.00"),
            status=Booking.STATUS_PAID,
        )
        self.client.force_login(self.host)

        res_wallet = self.client.get("/api/host/wallet/")
        self.assertEqual(res_wallet.status_code, 200, res_wallet.data)
        self.assertEqual(res_wallet.data["summary"]["pending_balance"], "90.00")
        self.assertEqual(res_wallet.data["summary"]["total_earned"], "0.00")
        self.assertEqual(res_wallet.data["summary"]["reserved_or_paid_out"], "0.00")
        self.assertEqual(res_wallet.data["summary"]["withdrawable_balance"], "0.00")
        self.assertEqual(res_wallet.data["withdrawals"], [])

        res_fail = self.client.post(
            "/api/host/wallet/withdraw/",
            {
                "amount": "100.00",
                "payout_method": "upi",
                "payout_destination": "host@okaxis",
            },
            format="json",
        )
        self.assertEqual(res_fail.status_code, 400)
        self.assertEqual(WithdrawalRequest.objects.count(), 0)

        # Paid booking ended -1h (amount 200, host_earning 180)
        self._create_booking(
            end_offset_hours=-1,
            amount=Decimal("200.00"),
            platform_fee=Decimal("20.00"),
            host_earning=Decimal("180.00"),
            status=Booking.STATUS_PAID,
        )
        res_ok = self.client.post(
            "/api/host/wallet/withdraw/",
            {
                "amount": "150.00",
                "payout_method": "upi",
                "payout_destination": "host@okaxis",
            },
            format="json",
        )
        self.assertEqual(res_ok.status_code, 201, res_ok.data)
        self.assertEqual(res_ok.data["withdrawal"]["amount"], "150.00")
        self.assertEqual(res_ok.data["withdrawal"]["payout_method"], "upi")
        self.assertEqual(res_ok.data["withdrawal"]["payout_destination"], "host@okaxis")
        self.assertEqual(res_ok.data["withdrawal"]["status"], WithdrawalRequest.STATUS_PENDING)
        self.assertIsNone(res_ok.data["withdrawal"]["processed_at"])
        self.assertEqual(res_ok.data["summary"]["pending_balance"], "90.00")
        self.assertEqual(res_ok.data["summary"]["total_earned"], "180.00")
        self.assertEqual(res_ok.data["summary"]["reserved_or_paid_out"], "150.00")
        self.assertEqual(res_ok.data["summary"]["withdrawable_balance"], "30.00")

        # Second withdraw of 50 -> 400 (remaining withdrawable is only 30.00)
        res_over = self.client.post(
            "/api/host/wallet/withdraw/",
            {
                "amount": "50.00",
                "payout_method": "bank",
                "payout_destination": "HDFC0001234 / 1234567890",
            },
            format="json",
        )
        self.assertEqual(res_over.status_code, 400)
        self.assertEqual(WithdrawalRequest.objects.count(), 1)

    def test_rejected_withdrawal_releases_balance_and_minimum_100_enforced(self):
        self._create_booking(
            end_offset_hours=-1,
            amount=Decimal("222.22"),
            platform_fee=Decimal("22.22"),
            host_earning=Decimal("200.00"),
            status=Booking.STATUS_PAID,
        )
        self.client.force_login(self.host)

        # Minimum 100.00 enforced
        res_min = self.client.post(
            "/api/host/wallet/withdraw/",
            {
                "amount": "99.99",
                "payout_method": "upi",
                "payout_destination": "host@okicici",
            },
            format="json",
        )
        self.assertEqual(res_min.status_code, 400)
        self.assertEqual(WithdrawalRequest.objects.count(), 0)

        # Valid 100.00 withdrawal reserves 100.00
        res_create = self.client.post(
            "/api/host/wallet/withdraw/",
            {
                "amount": "100.00",
                "payout_method": "upi",
                "payout_destination": "host@okicici",
            },
            format="json",
        )
        self.assertEqual(res_create.status_code, 201, res_create.data)
        wr = WithdrawalRequest.objects.get(pk=res_create.data["withdrawal"]["id"])
        self.assertEqual(
            get_host_wallet_summary(self.host)["withdrawable_balance"],
            Decimal("100.00"),
        )

        # Admin rejects pending withdrawal -> releases 100.00 and stamps processed_at
        model_admin = WithdrawalRequestAdmin(WithdrawalRequest, AdminSite())
        request = RequestFactory().post("/admin/bookings/withdrawalrequest/")
        request.user = self.admin
        with patch.object(model_admin, "message_user"):
            model_admin.mark_rejected(request, WithdrawalRequest.objects.filter(pk=wr.pk))

        wr.refresh_from_db()
        self.assertEqual(wr.status, WithdrawalRequest.STATUS_REJECTED)
        self.assertIsNotNone(wr.processed_at)
        rejected_at = wr.processed_at
        summary_after = get_host_wallet_summary(self.host)
        self.assertEqual(summary_after["reserved_or_paid_out"], Decimal("0.00"))
        self.assertEqual(summary_after["withdrawable_balance"], Decimal("200.00"))

        # Running mark_paid on an already rejected withdrawal is a no-op
        with patch.object(model_admin, "message_user"):
            model_admin.mark_paid(request, WithdrawalRequest.objects.filter(pk=wr.pk))
        wr.refresh_from_db()
        self.assertEqual(wr.status, WithdrawalRequest.STATUS_REJECTED)
        self.assertEqual(wr.processed_at, rejected_at)

    def test_wallet_ledger_includes_completed_excludes_cancelled_created_and_other_host(self):
        # Included in total_earned
        self._create_booking(
            end_offset_hours=-1,
            host_earning=Decimal("120.00"),
            status=Booking.STATUS_PAID,
        )
        self._create_booking(
            end_offset_hours=-3,
            host_earning=Decimal("80.00"),
            status=Booking.STATUS_COMPLETED,
        )
        # Included in pending_balance
        self._create_booking(
            end_offset_hours=2,
            host_earning=Decimal("45.00"),
            status=Booking.STATUS_PAID,
        )
        # Excluded from both
        self._create_booking(
            end_offset_hours=-2,
            host_earning=Decimal("500.00"),
            status=Booking.STATUS_CANCELLED,
        )
        self._create_booking(
            end_offset_hours=-2,
            host_earning=Decimal("300.00"),
            status=Booking.STATUS_CREATED,
        )
        self._create_booking(
            end_offset_hours=2,
            host_earning=Decimal("250.00"),
            status=Booking.STATUS_COMPLETED,
        )
        # Other host's booking
        self._create_booking(
            charger=self.other_charger,
            end_offset_hours=-1,
            host_earning=Decimal("999.00"),
            status=Booking.STATUS_PAID,
        )

        # Other host's withdrawal
        create_withdrawal_request(self.other_host, Decimal("100.00"), "upi", "other@upi")

        wr = create_withdrawal_request(self.host, Decimal("100.00"), "bank", "ICIC0001 / 98765")
        model_admin = WithdrawalRequestAdmin(WithdrawalRequest, AdminSite())
        request = RequestFactory().post("/admin/bookings/withdrawalrequest/")
        request.user = self.admin
        with patch.object(model_admin, "message_user"):
            model_admin.mark_paid(request, WithdrawalRequest.objects.filter(pk=wr.pk))

        wr.refresh_from_db()
        self.assertEqual(wr.status, WithdrawalRequest.STATUS_PAID)
        self.assertIsNotNone(wr.processed_at)
        paid_at = wr.processed_at

        # Running mark_rejected on already paid row is a no-op
        with patch.object(model_admin, "message_user"):
            model_admin.mark_rejected(request, WithdrawalRequest.objects.filter(pk=wr.pk))
        wr.refresh_from_db()
        self.assertEqual(wr.status, WithdrawalRequest.STATUS_PAID)
        self.assertEqual(wr.processed_at, paid_at)

        summary = get_host_wallet_summary(self.host)
        self.assertEqual(summary["pending_balance"], Decimal("45.00"))
        self.assertEqual(summary["total_earned"], Decimal("200.00"))
        self.assertEqual(summary["reserved_or_paid_out"], Decimal("100.00"))
        self.assertEqual(summary["withdrawable_balance"], Decimal("100.00"))

    def test_wallet_endpoints_auth_role_and_validation(self):
        # Unauthenticated -> 401
        self.assertEqual(self.client.get("/api/host/wallet/").status_code, 401)
        self.assertEqual(self.client.post("/api/host/wallet/withdraw/", {}, format="json").status_code, 401)

        # Driver and admin -> 403
        for user in (self.driver, self.admin):
            self.client.force_login(user)
            self.assertEqual(self.client.get("/api/host/wallet/").status_code, 403)
            self.assertEqual(
                self.client.post(
                    "/api/host/wallet/withdraw/",
                    {
                        "amount": "100.00",
                        "payout_method": "upi",
                        "payout_destination": "user@upi",
                    },
                    format="json",
                ).status_code,
                403,
            )
            with self.assertRaises(PermissionDenied):
                create_withdrawal_request(user, Decimal("100.00"), "upi", "user@upi")

        self._create_booking(
            end_offset_hours=-1,
            host_earning=Decimal("300.00"),
            status=Booking.STATUS_PAID,
        )
        self.client.force_login(self.host)

        # Invalid payout method -> 400
        res_bad_method = self.client.post(
            "/api/host/wallet/withdraw/",
            {
                "amount": "100.00",
                "payout_method": "crypto",
                "payout_destination": "0xabc",
            },
            format="json",
        )
        self.assertEqual(res_bad_method.status_code, 400)

        # Empty / whitespace payout destination -> 400
        res_empty_dest = self.client.post(
            "/api/host/wallet/withdraw/",
            {
                "amount": "100.00",
                "payout_method": "bank",
                "payout_destination": "   ",
            },
            format="json",
        )
        self.assertEqual(res_empty_dest.status_code, 400)

        # Two valid withdrawals return newest-first
        r1 = self.client.post(
            "/api/host/wallet/withdraw/",
            {
                "amount": "100.00",
                "payout_method": "upi",
                "payout_destination": "first@upi",
            },
            format="json",
        )
        r2 = self.client.post(
            "/api/host/wallet/withdraw/",
            {
                "amount": "120.00",
                "payout_method": "bank",
                "payout_destination": "SBIN0001234 / 111222333",
            },
            format="json",
        )
        self.assertEqual(r1.status_code, 201)
        self.assertEqual(r2.status_code, 201)

        res_list = self.client.get("/api/host/wallet/")
        self.assertEqual(res_list.status_code, 200)
        self.assertEqual(
            [w["id"] for w in res_list.data["withdrawals"]],
            [r2.data["withdrawal"]["id"], r1.data["withdrawal"]["id"]],
        )
        self.assertEqual(res_list.data["summary"]["withdrawable_balance"], "80.00")


@override_settings(
    PLATFORM_FEE_PERCENT=Decimal("10.00"),
    PASSWORD_HASHERS=["django.contrib.auth.hashers.MD5PasswordHasher"],
)
class WithdrawalAtomicityTests(TransactionTestCase):
    def setUp(self):
        self.host = User.objects.create_user(
            username="host@example.com",
            email="host@example.com",
            password="StrongPassword1!",
            role=User.ROLE_HOST,
            is_approved=True,
        )
        self.driver = User.objects.create_user(
            username="driver@example.com",
            email="driver@example.com",
            password="StrongPassword1!",
            role=User.ROLE_DRIVER,
            is_approved=True,
        )
        self.charger = Charger.objects.create(
            host=self.host,
            title="Atomic Wallet Charger",
            price_per_hour=Decimal("200.00"),
            is_active=True,
            is_approved=True,
        )
        end = timezone.now().replace(second=0, microsecond=0) - timedelta(hours=1)
        Booking.objects.create(
            driver=self.driver,
            charger=self.charger,
            start=end - timedelta(hours=1),
            end=end,
            amount=Decimal("222.22"),
            platform_fee=Decimal("22.22"),
            host_earning=Decimal("200.00"),
            status=Booking.STATUS_PAID,
        )

    def test_create_withdrawal_locks_host_row_inside_atomic_block(self):
        lock_calls = []
        original_sfu = User.objects.select_for_update

        def spy_sfu(*args, **kwargs):
            lock_calls.append(connection.in_atomic_block)
            return original_sfu(*args, **kwargs)

        outcomes = []
        with patch.object(User.objects, "select_for_update", side_effect=spy_sfu):
            for _ in range(2):
                try:
                    wr = create_withdrawal_request(
                        self.host, Decimal("150.00"), "upi", "host@upi"
                    )
                    outcomes.append(("ok", wr.id))
                except ValidationError:
                    outcomes.append(("rejected", None))

        self.assertEqual(lock_calls, [True, True])
        self.assertEqual([o[0] for o in outcomes], ["ok", "rejected"])
        self.assertEqual(WithdrawalRequest.objects.filter(host=self.host).count(), 1)
