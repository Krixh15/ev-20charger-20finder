from django.urls import path

from . import views

app_name = "bookings"

urlpatterns = [
    path("", views.bookings_view, name="list_create"),
]
