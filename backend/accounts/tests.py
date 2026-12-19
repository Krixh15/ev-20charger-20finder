import re
from datetime import timedelta

from django.conf import settings
from django.core import mail
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import User


@override_settings(
    EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend",
    PASSWORD_HASHERS=["django.contrib.auth.hashers.MD5PasswordHasher"],
)
class AuthApiTests(TestCase):
    def setUp(self):
        self.client = APIClient()

    def _signup_and_get_otp(self, email="driver@example.com", role=User.ROLE_DRIVER, name="Alex Rider", password="StrongPassword1!"):
        res = self.client.post(
            "/api/auth/signup/",
            {"name": name, "email": email, "password": password, "role": role},
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(len(mail.outbox), 1)
        match = re.search(r"\b(\d{6})\b", mail.outbox[0].body)
        self.assertIsNotNone(match, f"No 6-digit OTP found in email body: {mail.outbox[0].body}")
        return match.group(1)

    def test_csrf_endpoint_sets_cookie_and_returns_token(self):
        res = self.client.get("/api/auth/csrf/")
        self.assertEqual(res.status_code, 200)
        self.assertIn("csrfToken", res.data)
        self.assertTrue(res.data["csrfToken"])
        self.assertIn("csrftoken", res.cookies)

    def test_me_requires_authentication_returns_401(self):
        res = self.client.get("/api/auth/me/")
        self.assertEqual(res.status_code, 401)

    def test_me_returns_authenticated_user_payload(self):
        user = User.objects.create_user(
            username="driver@example.com",
            email="driver@example.com",
            first_name="Alex",
            password="StrongPassword1!",
            role=User.ROLE_DRIVER,
            is_approved=True,
        )
        self.client.force_login(user)

        res = self.client.get("/api/auth/me/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(
            res.data["user"],
            {
                "id": user.id,
                "email": "driver@example.com",
                "name": "Alex",
                "role": User.ROLE_DRIVER,
                "is_approved": True,
                "is_staff": False,
            },
        )

    def test_signup_rejects_admin_role(self):
        res = self.client.post(
            "/api/auth/signup/",
            {
                "name": "Mallory",
                "email": "m@example.com",
                "password": "StrongPassword1!",
                "role": "admin",
            },
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertEqual(len(mail.outbox), 0)
        self.assertFalse(User.objects.filter(email="m@example.com").exists())

    def test_signup_rejects_duplicate_email_case_insensitive(self):
        User.objects.create_user(
            username="user@example.com",
            email="user@example.com",
            password="StrongPassword1!",
        )

        res = self.client.post(
            "/api/auth/signup/",
            {
                "name": "Second User",
                "email": "USER@example.com",
                "password": "StrongPassword1!",
                "role": User.ROLE_DRIVER,
            },
            format="json",
        )

        self.assertEqual(res.status_code, 400)
        self.assertEqual(User.objects.filter(email="user@example.com").count(), 1)
        self.assertEqual(len(mail.outbox), 0)

    def test_signup_rejects_weak_password(self):
        res = self.client.post(
            "/api/auth/signup/",
            {
                "name": "Weak Pass",
                "email": "weak@example.com",
                "password": "123",
                "role": User.ROLE_DRIVER,
            },
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertEqual(len(mail.outbox), 0)

    def test_signup_rejects_email_longer_than_150_chars(self):
        long_email = f"{'a' * 139}@example.com"
        self.assertEqual(len(long_email), 151)

        res = self.client.post(
            "/api/auth/signup/",
            {
                "name": "Long Email",
                "email": long_email,
                "password": "StrongPassword1!",
                "role": User.ROLE_DRIVER,
            },
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("email", res.data)
        self.assertEqual(len(mail.outbox), 0)

    def test_signup_stores_hashed_password_and_otp_not_plaintext_and_sends_email(self):
        password = "StrongPassword1!"
        otp = self._signup_and_get_otp(email="USER@Example.com", password=password)

        self.assertEqual(mail.outbox[0].from_email, settings.DEFAULT_FROM_EMAIL)
        self.assertEqual(mail.outbox[0].to, ["user@example.com"])

        pending = self.client.session["pending_signup"]
        self.assertEqual(pending["email"], "user@example.com")
        self.assertEqual(pending["attempts"], 0)
        self.assertIn("password_hash", pending)
        self.assertNotIn("password", pending)
        self.assertNotEqual(pending["password_hash"], password)
        self.assertIn("otp_hash", pending)
        self.assertNotIn("otp", pending)
        self.assertNotEqual(pending["otp_hash"], otp)
        self.assertNotIn(password, str(pending))
        self.assertNotIn(otp, str(pending))

    def test_driver_signup_and_verify_otp_logs_in_approved(self):
        otp = self._signup_and_get_otp(email="Driver@Example.com", role=User.ROLE_DRIVER, name="Alex")

        res = self.client.post(
            "/api/auth/verify-otp/",
            {"email": "driver@example.com", "otp": otp},
            format="json",
        )
        self.assertEqual(res.status_code, 201)
        self.assertEqual(res.data["user"]["email"], "driver@example.com")
        self.assertEqual(res.data["user"]["name"], "Alex")
        self.assertEqual(res.data["user"]["role"], User.ROLE_DRIVER)
        self.assertTrue(res.data["user"]["is_approved"])
        self.assertFalse(res.data["user"]["is_staff"])
        self.assertNotIn("pending_signup", self.client.session)

        user = User.objects.get(email="driver@example.com")
        self.assertTrue(user.check_password("StrongPassword1!"))

        me_res = self.client.get("/api/auth/me/")
        self.assertEqual(me_res.status_code, 200)
        self.assertEqual(me_res.data["user"]["id"], user.id)

    def test_host_signup_and_verify_otp_creates_unapproved_host_and_logs_in(self):
        otp = self._signup_and_get_otp(email="host@example.com", role=User.ROLE_HOST, name="Sam Host")

        res = self.client.post(
            "/api/auth/verify-otp/",
            {"email": "HOST@example.com", "otp": otp},
            format="json",
        )
        self.assertEqual(res.status_code, 201)
        self.assertEqual(res.data["user"]["role"], User.ROLE_HOST)
        self.assertFalse(res.data["user"]["is_approved"])
        self.assertFalse(res.data["user"]["is_staff"])

        me_res = self.client.get("/api/auth/me/")
        self.assertEqual(me_res.status_code, 200)
        self.assertFalse(me_res.data["user"]["is_approved"])

    def test_verify_otp_rejects_email_mismatch(self):
        otp = self._signup_and_get_otp(email="alice@example.com")

        res = self.client.post(
            "/api/auth/verify-otp/",
            {"email": "bob@example.com", "otp": otp},
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertFalse(User.objects.filter(email="alice@example.com").exists())
        self.assertFalse(User.objects.filter(email="bob@example.com").exists())

    def test_verify_otp_rejects_expired_otp(self):
        otp = self._signup_and_get_otp(email="exp@example.com")
        session = self.client.session
        pending = session["pending_signup"]
        pending["expires_at"] = (timezone.now() - timedelta(minutes=1)).isoformat()
        session["pending_signup"] = pending
        session.save()

        res = self.client.post(
            "/api/auth/verify-otp/",
            {"email": "exp@example.com", "otp": otp},
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertNotIn("pending_signup", self.client.session)
        self.assertFalse(User.objects.filter(email="exp@example.com").exists())

    def test_otp_locks_out_after_five_wrong_attempts(self):
        otp = self._signup_and_get_otp(email="lockout@example.com")
        wrong_otp = "000000" if otp != "000000" else "111111"

        for _ in range(5):
            res = self.client.post(
                "/api/auth/verify-otp/",
                {"email": "lockout@example.com", "otp": wrong_otp},
                format="json",
            )
            self.assertEqual(res.status_code, 400)

        self.assertNotIn("pending_signup", self.client.session)

        res = self.client.post(
            "/api/auth/verify-otp/",
            {"email": "lockout@example.com", "otp": otp},
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertFalse(User.objects.filter(email="lockout@example.com").exists())

    def test_verify_otp_rejects_tampered_admin_role_in_session(self):
        otp = self._signup_and_get_otp(email="tamper@example.com")
        session = self.client.session
        pending = session["pending_signup"]
        pending["role"] = User.ROLE_ADMIN
        session["pending_signup"] = pending
        session.save()

        res = self.client.post(
            "/api/auth/verify-otp/",
            {"email": "tamper@example.com", "otp": otp},
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertFalse(User.objects.filter(email="tamper@example.com").exists())

    def test_verify_otp_handles_concurrent_duplicate_email(self):
        otp = self._signup_and_get_otp(email="race@example.com")
        User.objects.create_user(
            username="race@example.com",
            email="race@example.com",
            password="StrongPassword1!",
        )

        res = self.client.post(
            "/api/auth/verify-otp/",
            {"email": "race@example.com", "otp": otp},
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertEqual(User.objects.filter(email="race@example.com").count(), 1)
        self.assertNotIn("pending_signup", self.client.session)

    def test_unapproved_host_can_login_with_is_approved_false(self):
        User.objects.create_user(
            username="h@example.com",
            email="h@example.com",
            password="StrongPassword1!",
            role=User.ROLE_HOST,
            is_approved=False,
        )
        res = self.client.post(
            "/api/auth/login/",
            {"email": "h@example.com", "password": "StrongPassword1!"},
            format="json",
        )
        self.assertEqual(res.status_code, 200)
        self.assertFalse(res.data["user"]["is_approved"])

        me_res = self.client.get("/api/auth/me/")
        self.assertEqual(me_res.status_code, 200)
        self.assertFalse(me_res.data["user"]["is_approved"])

    def test_login_normalizes_email_and_rejects_inactive_and_wrong_password(self):
        User.objects.create_user(
            username="driver@example.com",
            email="driver@example.com",
            password="StrongPassword1!",
            is_active=True,
        )
        User.objects.create_user(
            username="inactive@example.com",
            email="inactive@example.com",
            password="StrongPassword1!",
            is_active=False,
        )

        ok_res = self.client.post(
            "/api/auth/login/",
            {"email": "DRIVER@example.com", "password": "StrongPassword1!"},
            format="json",
        )
        self.assertEqual(ok_res.status_code, 200)

        bad_pw_res = self.client.post(
            "/api/auth/login/",
            {"email": "driver@example.com", "password": "WrongPassword!"},
            format="json",
        )
        self.assertEqual(bad_pw_res.status_code, 401)

        inactive_res = self.client.post(
            "/api/auth/login/",
            {"email": "inactive@example.com", "password": "StrongPassword1!"},
            format="json",
        )
        self.assertEqual(inactive_res.status_code, 401)

    def test_logout_clears_session(self):
        user = User.objects.create_user(
            username="driver@example.com",
            email="driver@example.com",
            password="StrongPassword1!",
        )
        self.client.force_login(user)

        res = self.client.post("/api/auth/logout/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data, {"status": "ok"})
        self.assertEqual(self.client.get("/api/auth/me/").status_code, 401)

    def test_admin_summary_rejects_non_staff(self):
        driver = User.objects.create_user(
            username="d@example.com",
            email="d@example.com",
            password="StrongPassword1!",
            role=User.ROLE_DRIVER,
        )
        host = User.objects.create_user(
            username="h@example.com",
            email="h@example.com",
            password="StrongPassword1!",
            role=User.ROLE_HOST,
        )
        non_staff_admin = User.objects.create_user(
            username="fakeadmin@example.com",
            email="fakeadmin@example.com",
            password="StrongPassword1!",
            role=User.ROLE_ADMIN,
            is_staff=False,
        )
        staff = User.objects.create_user(
            username="staff@example.com",
            email="staff@example.com",
            password="StrongPassword1!",
            role=User.ROLE_ADMIN,
            is_staff=True,
        )

        # Unauthenticated
        self.assertIn(self.client.get("/api/admin/overview/").status_code, (401, 403))

        for user in (driver, host, non_staff_admin):
            self.client.force_login(user)
            self.assertEqual(self.client.get("/api/admin/overview/").status_code, 403)

        self.client.force_login(staff)
        res = self.client.get("/api/admin/overview/")
        self.assertEqual(res.status_code, 200)
        self.assertIn("users", res.data)
        self.assertIn("chargers", res.data)
        self.assertIn("bookings", res.data)

    def test_csrf_enforced_on_login_and_logout(self):
        User.objects.create_user(
            username="csrf@example.com",
            email="csrf@example.com",
            password="StrongPassword1!",
        )
        csrf_client = APIClient(enforce_csrf_checks=True)

        no_csrf_signup = csrf_client.post(
            "/api/auth/signup/",
            {
                "name": "No CSRF",
                "email": "nocsrf@example.com",
                "password": "StrongPassword1!",
                "role": User.ROLE_DRIVER,
            },
            format="json",
        )
        self.assertEqual(no_csrf_signup.status_code, 403)
        self.assertIn("detail", no_csrf_signup.json())

        no_csrf_res = csrf_client.post(
            "/api/auth/login/",
            {"email": "csrf@example.com", "password": "StrongPassword1!"},
            format="json",
        )
        self.assertEqual(no_csrf_res.status_code, 403)
        self.assertIn("detail", no_csrf_res.json())

        token_res = csrf_client.get("/api/auth/csrf/")
        self.assertEqual(token_res.status_code, 200)
        token = token_res.data["csrfToken"]

        login_res = csrf_client.post(
            "/api/auth/login/",
            {"email": "csrf@example.com", "password": "StrongPassword1!"},
            format="json",
            HTTP_X_CSRFTOKEN=token,
        )
        self.assertEqual(login_res.status_code, 200)

        bad_logout = csrf_client.post("/api/auth/logout/")
        self.assertEqual(bad_logout.status_code, 403)

        # Rotate token after login (Django rotates CSRF token on login)
        new_token = csrf_client.get("/api/auth/csrf/").data["csrfToken"]
        ok_logout = csrf_client.post("/api/auth/logout/", HTTP_X_CSRFTOKEN=new_token)
        self.assertEqual(ok_logout.status_code, 200)
