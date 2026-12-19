from django.urls import path

from . import views

app_name = "chargers"

urlpatterns = [
    path("chargers/", views.chargers_list_view, name="list"),
    path("chargers/<int:pk>/", views.charger_detail_view, name="detail"),
    path("chargers/<int:pk>/slots/", views.charger_slots_view, name="slots"),
    path("host/chargers/", views.host_chargers_view, name="host_list"),
    path("host/chargers/<int:pk>/", views.host_charger_detail_view, name="host_detail"),
]
