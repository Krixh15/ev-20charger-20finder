from decimal import Decimal

import django.core.validators
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("chargers", "0001_initial"),
    ]

    operations = [
        migrations.RenameField(
            model_name="charger",
            old_name="price_per_kwh",
            new_name="price_per_hour",
        ),
        migrations.AlterField(
            model_name="charger",
            name="price_per_hour",
            field=models.DecimalField(
                decimal_places=2,
                default=Decimal("50.00"),
                max_digits=8,
                validators=[django.core.validators.MinValueValidator(Decimal("0.01"))],
            ),
        ),
        migrations.AddField(
            model_name="charger",
            name="is_active",
            field=models.BooleanField(default=True),
        ),
        migrations.RemoveField(
            model_name="charger",
            name="status",
        ),
        migrations.RemoveField(
            model_name="charger",
            name="status_changed_at",
        ),
    ]
