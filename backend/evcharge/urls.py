from django.contrib import admin
from django.urls import include, path, re_path

from accounts.views import admin_overview_view
from bookings.views import (
    host_wallet_view,
    host_wallet_withdraw_view,
    razorpay_webhook_view,
)
from evcharge.views import spa_index_view

handler404 = "evcharge.views.custom_404"
handler500 = "evcharge.views.custom_500"

urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/auth/", include("accounts.urls")),
    path("api/admin/overview/", admin_overview_view, name="admin_overview"),
    path("api/", include("chargers.urls")),
    path("api/bookings/", include("bookings.urls")),
    path("api/host/wallet/", host_wallet_view, name="host_wallet"),
    path("api/host/wallet/withdraw/", host_wallet_withdraw_view, name="host_wallet_withdraw"),
    path("api/webhooks/razorpay/", razorpay_webhook_view, name="razorpay_webhook"),
    re_path(r"^(?!api/|admin/|static/).*$", spa_index_view, name="spa_index"),
]
