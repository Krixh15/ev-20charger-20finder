from django.contrib import admin

from .models import Charger


@admin.register(Charger)
class ChargerAdmin(admin.ModelAdmin):
    list_display = ("title", "host", "plug_type", "price_per_hour", "is_active", "is_approved")
    list_filter = ("plug_type", "is_active", "is_approved")
    search_fields = ("title", "address", "host__username")
    actions = ["approve_chargers"]

    def approve_chargers(self, request, queryset):
        updated = queryset.update(is_approved=True)
        self.message_user(request, f"{updated} chargers approved")

    approve_chargers.short_description = "Approve selected chargers"
