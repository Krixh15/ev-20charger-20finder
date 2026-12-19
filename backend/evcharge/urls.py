from django.contrib import admin
from django.urls import include, path

from accounts.views import admin_overview_view
from bookings.views import razorpay_webhook_view

handler404 = "evcharge.views.custom_404"
handler500 = "evcharge.views.custom_500"

urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/auth/", include("accounts.urls")),
    path("api/admin/overview/", admin_overview_view, name="admin_overview"),
    path("api/", include("chargers.urls")),
    path("api/bookings/", include("bookings.urls")),
    path("api/webhooks/razorpay/", razorpay_webhook_view, name="razorpay_webhook"),
]
