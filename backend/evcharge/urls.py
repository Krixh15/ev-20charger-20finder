from django.contrib import admin
from django.urls import include, path

from accounts.views import admin_overview_view

handler404 = "evcharge.views.custom_404"
handler500 = "evcharge.views.custom_500"

urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/auth/", include("accounts.urls")),
    path("api/admin/overview/", admin_overview_view, name="admin_overview"),
    path("chargers/", include("chargers.urls")),
    path("bookings/", include("bookings.urls")),
]
