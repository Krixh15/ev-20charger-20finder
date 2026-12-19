from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db.models import Q
from rest_framework import serializers

from .models import User

PUBLIC_ROLE_CHOICES = [
    (User.ROLE_DRIVER, "Driver"),
    (User.ROLE_HOST, "Host"),
]


class UserSerializer(serializers.ModelSerializer):
    name = serializers.CharField(source="first_name", read_only=True)

    class Meta:
        model = User
        fields = ["id", "email", "name", "role", "is_approved", "is_staff"]
        read_only_fields = fields


class SignupSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=150, allow_blank=False, trim_whitespace=True)
    email = serializers.EmailField(max_length=150)
    password = serializers.CharField(write_only=True, allow_blank=False, trim_whitespace=False)
    role = serializers.ChoiceField(choices=PUBLIC_ROLE_CHOICES)

    def validate_email(self, value):
        email = value.strip().lower()
        if User.objects.filter(Q(email__iexact=email) | Q(username__iexact=email)).exists():
            raise serializers.ValidationError("A user with that email already exists.")
        return email

    def validate(self, attrs):
        candidate = User(
            username=attrs["email"],
            email=attrs["email"],
            first_name=attrs["name"],
        )
        try:
            validate_password(attrs["password"], user=candidate)
        except DjangoValidationError as exc:
            raise serializers.ValidationError({"password": list(exc.messages)})
        return attrs


class VerifyOtpSerializer(serializers.Serializer):
    email = serializers.EmailField(max_length=150)
    otp = serializers.CharField(allow_blank=False, max_length=32, trim_whitespace=True)

    def validate_email(self, value):
        return value.strip().lower()


class LoginSerializer(serializers.Serializer):
    email = serializers.EmailField(max_length=150)
    password = serializers.CharField(write_only=True, allow_blank=False, trim_whitespace=False)

    def validate_email(self, value):
        return value.strip().lower()
