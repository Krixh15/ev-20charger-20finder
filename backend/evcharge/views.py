from django.shortcuts import render, redirect
from django.contrib.auth import authenticate, login
from django.contrib import messages
from django.contrib.auth.decorators import login_required
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError
from accounts.models import User
from bookings.models import Booking
from chargers.models import Charger
from django.utils import timezone
from django.core.mail import send_mail
import random

# Home view
def home(request):
    return render(request, 'index.html')

# Login view: handles GET (show form) and POST (authenticate)
def login_view(request):
    if request.method == 'POST':
        email = (request.POST.get('email') or '').strip().lower()
        password = request.POST.get('password')
        # Using email as username
        user = authenticate(request, username=email, password=password)
        if user is not None and user.is_active and user.is_approved:
            login(request, user)
            # Redirect based on role
            if user.role == User.ROLE_HOST:
                return redirect('host_dashboard')
            if user.role == User.ROLE_ADMIN:
                return redirect('admin_dashboard')
            return redirect('driver_dashboard')
        messages.error(request, 'Invalid credentials or account not approved')
    return render(request, 'login.html')

# Signup view: send OTP and verify
def signup_view(request):
    if request.method == 'POST':
        if 'otp' in request.POST:
            # Verify OTP
            otp_entered = request.POST.get('otp')
            otp_stored = request.session.get('signup_otp')
            if otp_entered == otp_stored:
                # Create user
                name = request.session.get('signup_name')
                email = request.session.get('signup_email')
                password = request.session.get('signup_password')
                role = request.session.get('signup_role')
                user = User.objects.create_user(username=email, email=email, password=password)
                user.first_name = name
                user.role = role
                user.is_approved = False if role == User.ROLE_HOST else True
                if role == User.ROLE_ADMIN:
                    user.is_staff = True
                    user.is_superuser = True
                    user.is_approved = True
                user.save()
                # Clear session
                del request.session['signup_otp']
                del request.session['signup_name']
                del request.session['signup_email']
                del request.session['signup_password']
                del request.session['signup_role']
                # Log in
                user = authenticate(request, username=email, password=password)
                if user:
                    login(request, user)
                    if user.role == User.ROLE_HOST:
                        return redirect('host_dashboard')
                    if user.role == User.ROLE_ADMIN:
                        return redirect('admin_dashboard')
                    return redirect('driver_dashboard')
            else:
                messages.error(request, 'Invalid OTP')
                return render(request, 'signup.html', {'show_otp': True})
        else:
            # Initial signup
            name = request.POST.get('name')
            email = (request.POST.get('email') or '').strip().lower()
            password = request.POST.get('password')
            role = request.POST.get('role', User.ROLE_DRIVER)
            if User.objects.filter(email=email).exists() or User.objects.filter(username=email).exists():
                messages.error(request, 'A user with that email already exists')
                return render(request, 'signup.html')
            try:
                validate_password(password)
            except ValidationError as error:
                for message in error.messages:
                    messages.error(request, message)
                return render(request, 'signup.html')
            # Generate OTP
            otp = str(random.randint(100000, 999999))
            # Send email
            send_mail(
                'Your OTP for EV Charger Signup',
                f'Your OTP is: {otp}',
                'noreply@evcharge.com',
                [email],
                fail_silently=False,
            )
            # Store in session
            request.session['signup_otp'] = otp
            request.session['signup_name'] = name
            request.session['signup_email'] = email
            request.session['signup_password'] = password
            request.session['signup_role'] = role
            messages.success(request, 'OTP sent to your email')
            return render(request, 'signup.html', {'show_otp': True, 'email': email})
    return render(request, 'signup.html')

# Simple dashboards and pages
@login_required
def driver_dashboard(request):
    upcoming_bookings = (
        Booking.objects.filter(driver=request.user, start__gte=timezone.now())
        .select_related("charger")
        .order_by("start")[:3]
    )
    return render(
        request,
        'driver_dashboard.html',
        {
            "upcoming_bookings": upcoming_bookings,
        },
    )

@login_required
def host_dashboard(request):
    host_chargers = Charger.objects.filter(host=request.user)
    host_bookings = (
        Booking.objects.filter(charger__host=request.user)
        .select_related("charger", "driver")
        .order_by("-start")[:5]
    )
    return render(
        request,
        'host_dashboard.html',
        {
            "host_chargers_count": host_chargers.count(),
            "host_bookings": host_bookings,
        },
    )

@login_required
def admin_dashboard(request):
    return render(request, 'admin_dashboard.html')

def booking_page(request):
    return render(request, 'booking.html')

def payments_page(request):
    return render(request, 'payments.html')

def reviews_page(request):
    return render(request, 'reviews.html')

def contact_page(request):
    return render(request, 'contact.html')

def terms_page(request):
    return render(request, 'terms.html')

def privacy_page(request):
    return render(request, 'privacy.html')

# Custom error handlers
def custom_404(request, exception=None):
    return render(request, '404.html', status=404)

def custom_500(request):
    return render(request, '500.html', status=500)

def csrf_failure(request, reason=""):
    messages.error(request, "Your session expired. Please try again.")
    return render(request, "login.html", status=403)
