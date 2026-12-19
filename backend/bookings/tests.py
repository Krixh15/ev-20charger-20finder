from datetime import timedelta
from decimal import Decimal
from unittest.mock import patch

from django.core.exceptions import ValidationError
from django.db import connection
from django.db.models import ProtectedError
from django.test import TestCase, TransactionTestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import User
from chargers.models import Charger

from .models import Booking
from .services import ConflictError, create_booking_atomic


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
        self.assertEqual(self.client.get("/bookings/").status_code, 404)
        self.assertEqual(self.client.post("/bookings/payment-callback/", {}).status_code, 404)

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
