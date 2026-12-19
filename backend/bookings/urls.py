from django.urls import path

from . import views

app_name = "bookings"

urlpatterns = [
    path("", views.bookings_view, name="list_create"),
    path("<int:pk>/create-order/", views.create_order_view, name="create_order"),
    path("<int:pk>/confirm-payment/", views.confirm_payment_view, name="confirm_payment"),
    path("<int:pk>/cancel/", views.cancel_booking_view, name="cancel"),
]
