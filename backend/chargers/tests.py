from datetime import datetime, time, timedelta
from decimal import Decimal
from unittest.mock import Mock, patch

import requests
from django.core.cache import cache
from django.core.management import call_command
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import User
from bookings.models import Booking
from chargers.models import Charger
from chargers.ocm import classify_pricing, fetch_public_chargers


@override_settings(
    CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}},
    PASSWORD_HASHERS=["django.contrib.auth.hashers.MD5PasswordHasher"],
)
class ChargersApiTests(TestCase):
    def setUp(self):
        cache.clear()
        self.client = APIClient()
        self.host = User.objects.create_user(
            username="host@example.com",
            email="host@example.com",
            first_name="Host User",
            password="StrongPassword1!",
            role=User.ROLE_HOST,
            is_approved=True,
        )
        self.other_host = User.objects.create_user(
            username="otherhost@example.com",
            email="otherhost@example.com",
            first_name="Other Host",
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
        self.driver = User.objects.create_user(
            username="driver@example.com",
            email="driver@example.com",
            first_name="Driver User",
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

    def _create_charger(self, host=None, **overrides):
        defaults = {
            "host": host or self.host,
            "title": "Indiranagar Home Charger",
            "description": "7.4kW wallbox",
            "address": "100 Feet Rd, Bengaluru",
            "lat": 12.9716,
            "lng": 77.5946,
            "plug_type": "type2",
            "price_per_hour": Decimal("60.00"),
            "photo_url": "https://example.com/charger.jpg",
            "is_active": True,
            "is_approved": True,
        }
        defaults.update(overrides)
        return Charger.objects.create(**defaults)

    def _mock_ocm_response(self, payload):
        response = Mock()
        response.raise_for_status = Mock()
        response.json = Mock(return_value=payload)
        return response

    def test_chargers_api_returns_private_when_ocm_fails(self):
        charger = self._create_charger()

        with patch("chargers.ocm.requests.get", side_effect=requests.Timeout("boom")) as mock_get:
            res = self.client.get("/api/chargers/?lat=12.97&lng=77.59")

        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.data["public_error"])
        self.assertEqual(res.data["public"], [])
        self.assertEqual(len(res.data["private"]), 1)
        self.assertEqual(res.data["private"][0]["id"], charger.id)
        self.assertEqual(res.data["private"][0]["price_per_hour"], "60.00")
        self.assertFalse(res.data["private"][0]["is_busy_now"])
        self.assertEqual(mock_get.call_args.kwargs.get("timeout"), 8)
        self.assertIsNone(cache.get("ocm:13.0:77.6:25"))

    def test_ocm_usage_cost_classification(self):
        self.assertEqual(classify_pricing("Free"), "free")
        self.assertEqual(classify_pricing("Free - 24 hours"), "free")
        self.assertEqual(classify_pricing("0"), "free")
        self.assertEqual(classify_pricing("Rs 15/kWh"), "paid")
        self.assertEqual(classify_pricing("₹20 per hour"), "paid")
        self.assertEqual(classify_pricing("Free parking, Rs 18/kWh"), "paid")
        self.assertEqual(classify_pricing("Paid"), "paid")
        self.assertEqual(classify_pricing(None), "unknown")
        self.assertEqual(classify_pricing(""), "unknown")
        self.assertEqual(classify_pricing("   "), "unknown")
        self.assertEqual(classify_pricing("N/A"), "unknown")
        self.assertEqual(
            classify_pricing(None, {"IsPayAtLocation": False, "IsMembershipRequired": False}),
            "unknown",
        )
        self.assertEqual(
            classify_pricing("", {"IsPayAtLocation": True, "IsMembershipRequired": False}),
            "paid",
        )
        self.assertEqual(
            classify_pricing("", {"IsPayAtLocation": False, "IsMembershipRequired": True}),
            "unknown",
        )

    def test_ocm_caching_and_invalid_payload(self):
        sample_payload = [
            {
                "ID": 101,
                "AddressInfo": {
                    "Title": "MG Road Plaza",
                    "AddressLine1": "1 MG Rd",
                    "Town": "Bengaluru",
                    "Latitude": 12.975,
                    "Longitude": 77.605,
                },
                "UsageCost": "Free",
                "Connections": [
                    {"ConnectionType": {"Title": "Type 2 (Socket Only)"}},
                    {"ConnectionType": {"Title": "Type 2 (Socket Only)"}},
                    {"ConnectionType": {"Title": "CCS (Type 2)"}},
                ],
            },
            {
                "ID": 102,
                "AddressInfo": {
                    "Title": "Missing Coords",
                    "Latitude": None,
                    "Longitude": 77.6,
                },
                "UsageCost": "Paid",
            },
            {
                "ID": 103,
                "AddressInfo": {
                    "Title": 123,
                    "AddressLine1": ["bad"],
                    "Town": False,
                    "Latitude": 12.98,
                    "Longitude": 77.61,
                },
                "UsageCost": None,
            },
        ]
        with patch("chargers.ocm.requests.get", return_value=self._mock_ocm_response(sample_payload)) as mock_get:
            items1, err1 = fetch_public_chargers(12.9716, 77.5946, 500)
            items2, err2 = fetch_public_chargers(12.981, 77.61, 100)

        self.assertFalse(err1)
        self.assertFalse(err2)
        self.assertEqual(mock_get.call_count, 1)
        self.assertEqual(mock_get.call_args.kwargs["params"]["distance"], 100)
        self.assertEqual(mock_get.call_args.kwargs["timeout"], 8)
        self.assertEqual(len(items1), 2)
        self.assertEqual(items1, items2)
        self.assertEqual(
            items1[1],
            {
                "id": 103,
                "title": "Public Charger",
                "address": "",
                "town": "",
                "lat": 12.98,
                "lng": 77.61,
                "pricing_type": "unknown",
                "usage_cost": "",
                "connections": [],
            },
        )
        self.assertEqual(
            items1[0],
            {
                "id": 101,
                "title": "MG Road Plaza",
                "address": "1 MG Rd",
                "town": "Bengaluru",
                "lat": 12.975,
                "lng": 77.605,
                "pricing_type": "free",
                "usage_cost": "Free",
                "connections": ["Type 2 (Socket Only)", "CCS (Type 2)"],
            },
        )
        self.assertIsNotNone(cache.get("ocm:13.0:77.6:100"))

        with patch("chargers.ocm.requests.get", return_value=self._mock_ocm_response({"bad": "shape"})) as mock_bad:
            bad_items, bad_err = fetch_public_chargers(None, None, 25)

        self.assertTrue(bad_err)
        self.assertEqual(bad_items, [])
        self.assertEqual(mock_bad.call_args.kwargs["params"]["countrycode"], "IN")
        self.assertIsNone(cache.get("ocm:IN"))

    def test_ocm_default_india_cache_key(self):
        payload = [
            {
                "ID": 201,
                "AddressInfo": {
                    "Title": "Connaught Place",
                    "AddressLine1": "CP",
                    "Town": "New Delhi",
                    "Latitude": 28.63,
                    "Longitude": 77.22,
                },
                "UsageCost": "Rs 15/kWh",
                "Connections": [{"ConnectionType": {"Title": "CCS (Type 2)"}}],
            }
        ]
        with patch("chargers.ocm.requests.get", return_value=self._mock_ocm_response(payload)) as mock_get:
            items1, err1 = fetch_public_chargers(None, None, 25)
            items2, err2 = fetch_public_chargers(None, None, 25)

        self.assertFalse(err1)
        self.assertFalse(err2)
        self.assertEqual(mock_get.call_count, 1)
        self.assertEqual(items1, items2)
        self.assertIsNotNone(cache.get("ocm:IN"))

    def test_chargers_api_filters_visibility_and_computes_is_busy_now(self):
        visible_free = self._create_charger(title="Visible Free")
        visible_busy = self._create_charger(title="Visible Busy", plug_type="ccs")
        self._create_charger(title="Draft", is_approved=False)
        self._create_charger(title="Paused", is_active=False)
        self._create_charger(host=self.unapproved_host, title="Unapproved Host Charger")
        inactive_host = User.objects.create_user(
            username="inactivehost@example.com",
            email="inactivehost@example.com",
            password="StrongPassword1!",
            role=User.ROLE_HOST,
            is_approved=True,
            is_active=False,
        )
        self._create_charger(host=inactive_host, title="Inactive Host Charger")

        now = timezone.now()
        Booking.objects.create(
            driver=self.driver,
            charger=visible_busy,
            start=now - timedelta(minutes=15),
            end=now + timedelta(minutes=45),
            amount=Decimal("60.00"),
            status=Booking.STATUS_PAID,
        )
        Booking.objects.create(
            driver=self.driver,
            charger=visible_free,
            start=now - timedelta(minutes=15),
            end=now + timedelta(minutes=45),
            amount=Decimal("60.00"),
            status=Booking.STATUS_CREATED,
        )
        Booking.objects.create(
            driver=self.driver,
            charger=visible_free,
            start=now - timedelta(hours=3),
            end=now - timedelta(hours=1),
            amount=Decimal("120.00"),
            status=Booking.STATUS_PAID,
        )

        with patch("chargers.ocm.requests.get", return_value=self._mock_ocm_response([])):
            res = self.client.get("/api/chargers/")

        self.assertEqual(res.status_code, 200)
        by_title = {item["title"]: item for item in res.data["private"]}
        self.assertEqual(set(by_title.keys()), {"Visible Free", "Visible Busy"})
        self.assertFalse(by_title["Visible Free"]["is_busy_now"])
        self.assertTrue(by_title["Visible Busy"]["is_busy_now"])

    def test_chargers_api_filters_plug_pricing_and_validates_params(self):
        self._create_charger(title="Type2 Private", plug_type="type2")
        self._create_charger(title="CCS Private", plug_type="ccs")

        payload = [
            {
                "ID": 1,
                "AddressInfo": {"Title": "Free Type2", "Latitude": 12.97, "Longitude": 77.59},
                "UsageCost": "Free",
                "Connections": [{"ConnectionType": {"Title": "Type 2 (Socket Only)"}}],
            },
            {
                "ID": 2,
                "AddressInfo": {"Title": "Paid CCS", "Latitude": 12.98, "Longitude": 77.60},
                "UsageCost": "Rs 18/kWh",
                "Connections": [{"ConnectionType": {"Title": "CCS (Type 2)"}}],
            },
            {
                "ID": 3,
                "AddressInfo": {"Title": "Dual Free", "Latitude": 12.99, "Longitude": 77.61},
                "UsageCost": "Free",
                "Connections": [
                    {"ConnectionType": {"Title": "Type 2 (Socket Only)"}},
                    {"ConnectionType": {"Title": "CCS (Type 2)"}},
                ],
            },
        ]
        with patch("chargers.ocm.requests.get", return_value=self._mock_ocm_response(payload)):
            res_free = self.client.get("/api/chargers/?plug=type2&pricing=free")
            res_type2 = self.client.get("/api/chargers/?plug=type2")
            res_paid = self.client.get("/api/chargers/?plug=ccs&pricing=paid")
            res_private = self.client.get("/api/chargers/?pricing=private")

        self.assertEqual(res_free.status_code, 200)
        self.assertEqual(res_free.data["private"], [])
        self.assertEqual([p["title"] for p in res_free.data["public"]], ["Free Type2", "Dual Free"])

        self.assertEqual(res_type2.status_code, 200)
        self.assertEqual([p["title"] for p in res_type2.data["public"]], ["Free Type2", "Dual Free"])

        self.assertEqual(res_paid.status_code, 200)
        self.assertEqual([p["title"] for p in res_paid.data["private"]], ["CCS Private"])
        self.assertEqual([p["title"] for p in res_paid.data["public"]], ["Paid CCS"])

        self.assertEqual(res_private.status_code, 200)
        self.assertEqual(len(res_private.data["private"]), 2)
        self.assertEqual(res_private.data["public"], [])
        self.assertFalse(res_private.data["public_error"])

        self.assertEqual(self.client.get("/api/chargers/?lat=12.9").status_code, 400)
        self.assertEqual(self.client.get("/api/chargers/?lat=999&lng=77.6").status_code, 400)
        self.assertEqual(self.client.get("/api/chargers/?distance_km=abc").status_code, 400)

    def test_charger_detail_visibility(self):
        visible = self._create_charger()
        draft = self._create_charger(is_approved=False)
        paused = self._create_charger(is_active=False)
        unapproved_host_charger = self._create_charger(host=self.unapproved_host)

        res = self.client.get(f"/api/chargers/{visible.id}/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["id"], visible.id)
        self.assertEqual(res.data["price_per_hour"], "60.00")

        self.assertEqual(self.client.get(f"/api/chargers/{draft.id}/").status_code, 404)
        self.assertEqual(self.client.get(f"/api/chargers/{paused.id}/").status_code, 404)
        self.assertEqual(self.client.get(f"/api/chargers/{unapproved_host_charger.id}/").status_code, 404)

    def test_charger_slots_returns_clipped_paid_intervals(self):
        charger = self._create_charger()
        tz = timezone.get_current_timezone()
        target = (timezone.now().astimezone(tz) + timedelta(days=1)).date()
        day_start = timezone.make_aware(datetime.combine(target, time.min), tz)
        day_end = day_start + timedelta(days=1)

        # Crosses midnight into target day
        Booking.objects.create(
            driver=self.driver,
            charger=charger,
            start=day_start - timedelta(hours=1),
            end=day_start + timedelta(hours=2),
            amount=Decimal("180.00"),
            status=Booking.STATUS_PAID,
        )
        # Inside target day
        mid_start = day_start + timedelta(hours=10)
        mid_end = day_start + timedelta(hours=12)
        Booking.objects.create(
            driver=self.driver,
            charger=charger,
            start=mid_start,
            end=mid_end,
            amount=Decimal("120.00"),
            status=Booking.STATUS_PAID,
        )
        # Unexpired created hold should block the slot
        hold_start = day_start + timedelta(hours=13)
        hold_end = day_start + timedelta(hours=14)
        Booking.objects.create(
            driver=self.driver,
            charger=charger,
            start=hold_start,
            end=hold_end,
            amount=Decimal("60.00"),
            status=Booking.STATUS_CREATED,
            expires_at=timezone.now() + timedelta(minutes=10),
        )
        # Expired created hold should be ignored
        Booking.objects.create(
            driver=self.driver,
            charger=charger,
            start=day_start + timedelta(hours=16),
            end=day_start + timedelta(hours=17),
            amount=Decimal("60.00"),
            status=Booking.STATUS_CREATED,
            expires_at=timezone.now() - timedelta(minutes=1),
        )
        # Legacy created hold with no expires_at should be ignored
        Booking.objects.create(
            driver=self.driver,
            charger=charger,
            start=day_start + timedelta(hours=18),
            end=day_start + timedelta(hours=19),
            amount=Decimal("60.00"),
            status=Booking.STATUS_CREATED,
            expires_at=None,
        )
        # Non-paid should be ignored
        Booking.objects.create(
            driver=self.driver,
            charger=charger,
            start=day_start + timedelta(hours=14),
            end=day_start + timedelta(hours=16),
            amount=Decimal("120.00"),
            status=Booking.STATUS_CANCELLED,
        )
        # Outside target day
        Booking.objects.create(
            driver=self.driver,
            charger=charger,
            start=day_end + timedelta(hours=1),
            end=day_end + timedelta(hours=2),
            amount=Decimal("60.00"),
            status=Booking.STATUS_PAID,
        )

        res = self.client.get(f"/api/chargers/{charger.id}/slots/?date={target.isoformat()}")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["date"], target.isoformat())
        self.assertEqual(
            res.data["busy_slots"],
            [
                {"start": day_start.isoformat(), "end": (day_start + timedelta(hours=2)).isoformat()},
                {"start": mid_start.isoformat(), "end": mid_end.isoformat()},
                {"start": hold_start.isoformat(), "end": hold_end.isoformat()},
            ],
        )

        self.assertEqual(self.client.get(f"/api/chargers/{charger.id}/slots/").status_code, 400)
        self.assertEqual(self.client.get(f"/api/chargers/{charger.id}/slots/?date=bad-date").status_code, 400)

    def test_host_endpoints_require_host_role(self):
        charger = self._create_charger()

        # Unauthenticated -> 401
        self.assertEqual(self.client.get("/api/host/chargers/").status_code, 401)
        self.assertEqual(self.client.post("/api/host/chargers/", {}, format="json").status_code, 401)
        self.assertEqual(self.client.patch(f"/api/host/chargers/{charger.id}/", {}, format="json").status_code, 401)
        self.assertEqual(self.client.delete(f"/api/host/chargers/{charger.id}/").status_code, 401)

        # Driver and Admin -> 403
        for user in (self.driver, self.admin):
            self.client.force_login(user)
            self.assertEqual(self.client.get("/api/host/chargers/").status_code, 403)
            self.assertEqual(self.client.post("/api/host/chargers/", {}, format="json").status_code, 403)
            self.assertEqual(self.client.patch(f"/api/host/chargers/{charger.id}/", {}, format="json").status_code, 403)
            self.assertEqual(self.client.delete(f"/api/host/chargers/{charger.id}/").status_code, 403)

    def test_unapproved_host_can_save_draft_but_cannot_publish_or_activate(self):
        self.client.force_login(self.unapproved_host)
        res = self.client.post(
            "/api/host/chargers/",
            {
                "title": "Draft Driveway Charger",
                "description": "Pending approval",
                "address": "42 Residency Rd, Bengaluru",
                "lat": 12.9719,
                "lng": 77.6012,
                "plug_type": "type2",
                "price_per_hour": "75.00",
                "is_approved": True,
                "is_active": True,
            },
            format="json",
        )
        self.assertEqual(res.status_code, 201, res.data)
        self.assertFalse(res.data["is_approved"])

        charger_id = res.data["id"]
        charger = Charger.objects.get(pk=charger_id)
        self.assertFalse(charger.is_approved)
        self.assertEqual(charger.host, self.unapproved_host)

        list_res = self.client.get("/api/host/chargers/")
        self.assertEqual(list_res.status_code, 200)
        self.assertEqual([c["id"] for c in list_res.data], [charger_id])

        with patch("chargers.ocm.requests.get", return_value=self._mock_ocm_response([])):
            public_res = self.client.get("/api/chargers/")
        self.assertEqual(public_res.status_code, 200)
        self.assertEqual(public_res.data["private"], [])
        self.assertEqual(self.client.get(f"/api/chargers/{charger_id}/").status_code, 404)

    def test_approved_charger_address_change_resets_approval(self):
        charger = self._create_charger(is_approved=True)
        self.client.force_login(self.host)

        # Safe field edits keep approval
        res = self.client.patch(
            f"/api/host/chargers/{charger.id}/",
            {
                "title": "Updated Title",
                "description": "Updated description",
                "price_per_hour": "90.00",
                "photo_url": "https://example.com/new.jpg",
                "is_active": False,
                "address": charger.address,  # unchanged value must not reset approval
            },
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.data)
        charger.refresh_from_db()
        self.assertTrue(charger.is_approved)
        self.assertEqual(charger.price_per_hour, Decimal("90.00"))
        self.assertFalse(charger.is_active)

        # Changing address resets approval
        res_addr = self.client.patch(
            f"/api/host/chargers/{charger.id}/",
            {"address": "99 New Street, Bengaluru"},
            format="json",
        )
        self.assertEqual(res_addr.status_code, 200)
        charger.refresh_from_db()
        self.assertFalse(charger.is_approved)

        # Host cannot self-approve
        res_self = self.client.patch(
            f"/api/host/chargers/{charger.id}/",
            {"is_approved": True},
            format="json",
        )
        self.assertEqual(res_self.status_code, 200)
        charger.refresh_from_db()
        self.assertFalse(charger.is_approved)

        # Changing lat resets approval
        charger.is_approved = True
        charger.save(update_fields=["is_approved"])
        res_lat = self.client.patch(
            f"/api/host/chargers/{charger.id}/",
            {"lat": 12.9800},
            format="json",
        )
        self.assertEqual(res_lat.status_code, 200)
        charger.refresh_from_db()
        self.assertFalse(charger.is_approved)

        # Changing lng resets approval
        charger.is_approved = True
        charger.save(update_fields=["is_approved"])
        res_lng = self.client.patch(
            f"/api/host/chargers/{charger.id}/",
            {"lng": 77.6100},
            format="json",
        )
        self.assertEqual(res_lng.status_code, 200)
        charger.refresh_from_db()
        self.assertFalse(charger.is_approved)

    def test_host_charger_ownership_validation_and_delete_guard(self):
        charger = self._create_charger(host=self.host)
        self.client.force_login(self.other_host)
        self.assertEqual(
            self.client.patch(f"/api/host/chargers/{charger.id}/", {"title": "Hijack"}, format="json").status_code,
            404,
        )
        self.assertEqual(self.client.delete(f"/api/host/chargers/{charger.id}/").status_code, 404)

        self.client.force_login(self.host)
        # Invalid inputs rejected
        bad_price = self.client.patch(f"/api/host/chargers/{charger.id}/", {"price_per_hour": "0.00"}, format="json")
        self.assertEqual(bad_price.status_code, 400)
        bad_photo = self.client.patch(
            f"/api/host/chargers/{charger.id}/",
            {"photo_url": "javascript:alert(1)"},
            format="json",
        )
        self.assertEqual(bad_photo.status_code, 400)
        bad_lat = self.client.patch(f"/api/host/chargers/{charger.id}/", {"lat": 120}, format="json")
        self.assertEqual(bad_lat.status_code, 400)

        # Half-set coordinates rejected on POST and PATCH
        half_post_lat = self.client.post(
            "/api/host/chargers/",
            {
                "title": "Half Coords Post",
                "address": "10 Main Rd",
                "lat": 12.9716,
                "plug_type": "type2",
                "price_per_hour": "50.00",
            },
            format="json",
        )
        self.assertEqual(half_post_lat.status_code, 400)
        half_post_lng = self.client.post(
            "/api/host/chargers/",
            {
                "title": "Half Coords Post Lng",
                "address": "10 Main Rd",
                "lng": 77.5946,
                "plug_type": "type2",
                "price_per_hour": "50.00",
            },
            format="json",
        )
        self.assertEqual(half_post_lng.status_code, 400)

        no_coord_charger = self._create_charger(host=self.host, lat=None, lng=None)
        half_patch_add = self.client.patch(
            f"/api/host/chargers/{no_coord_charger.id}/",
            {"lat": 12.9716},
            format="json",
        )
        self.assertEqual(half_patch_add.status_code, 400)
        half_patch_clear = self.client.patch(
            f"/api/host/chargers/{charger.id}/",
            {"lat": None},
            format="json",
        )
        self.assertEqual(half_patch_clear.status_code, 400)

        # Paid booking blocks deletion
        now = timezone.now()
        booking = Booking.objects.create(
            driver=self.driver,
            charger=charger,
            start=now + timedelta(hours=1),
            end=now + timedelta(hours=2),
            amount=Decimal("60.00"),
            status=Booking.STATUS_PAID,
        )
        res_paid_del = self.client.delete(f"/api/host/chargers/{charger.id}/")
        self.assertEqual(res_paid_del.status_code, 409)
        self.assertEqual(
            res_paid_del.data["detail"],
            "Chargers with bookings cannot be deleted; pause it instead.",
        )
        self.assertTrue(Charger.objects.filter(pk=charger.id).exists())

        # Any booking history (e.g. cancelled or created hold) also blocks deletion
        booking.status = Booking.STATUS_CREATED
        booking.expires_at = now + timedelta(minutes=10)
        booking.save(update_fields=["status", "expires_at"])
        self.assertEqual(self.client.delete(f"/api/host/chargers/{charger.id}/").status_code, 409)

        booking.status = Booking.STATUS_CANCELLED
        booking.save(update_fields=["status"])
        self.assertEqual(self.client.delete(f"/api/host/chargers/{charger.id}/").status_code, 409)

        # Unbooked charger can be deleted
        booking.delete()
        self.assertEqual(self.client.delete(f"/api/host/chargers/{charger.id}/").status_code, 204)
        self.assertFalse(Charger.objects.filter(pk=charger.id).exists())

    def test_seed_data_command_creates_hourly_priced_chargers(self):
        Charger.objects.all().delete()
        call_command("seed_data")
        seeded = Charger.objects.all()
        self.assertGreaterEqual(seeded.count(), 2)
        for charger in seeded:
            self.assertGreater(charger.price_per_hour, Decimal("0"))
