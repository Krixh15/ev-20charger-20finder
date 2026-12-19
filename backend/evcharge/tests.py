from pathlib import Path
from tempfile import TemporaryDirectory

from django.test import TestCase, override_settings


class SpaServingTests(TestCase):
    def test_non_api_route_serves_spa_and_unknown_api_returns_404(self):
        with TemporaryDirectory() as tmp_dir:
            spa_dir = Path(tmp_dir)
            (spa_dir / "index.html").write_text(
                "<!doctype html><html><body><div id='root'>EV ChargeShare</div></body></html>",
                encoding="utf-8",
            )

            with override_settings(SPA_DIR=spa_dir):
                for route in ("/", "/bookings", "/chargers/42", "/host/wallet"):
                    response = self.client.get(route)
                    self.assertEqual(response.status_code, 200, msg=f"Failed for {route}")
                    self.assertIn("text/html", response["Content-Type"])
                    self.assertContains(response, "EV ChargeShare")

                api_response = self.client.get("/api/does-not-exist/")
                self.assertEqual(api_response.status_code, 404)
                self.assertIn("application/json", api_response["Content-Type"])
                self.assertEqual(api_response.json(), {"detail": "Not found."})

    def test_missing_spa_build_returns_503_instead_of_500(self):
        with TemporaryDirectory() as tmp_dir:
            with override_settings(SPA_DIR=Path(tmp_dir)):
                response = self.client.get("/bookings")
                self.assertEqual(response.status_code, 503)
                self.assertIn("application/json", response["Content-Type"])
                self.assertIn("npm run build", response.json()["detail"])

    def test_spa_catch_all_rejects_unsafe_methods(self):
        response = self.client.post("/bookings", {})
        self.assertEqual(response.status_code, 405)
