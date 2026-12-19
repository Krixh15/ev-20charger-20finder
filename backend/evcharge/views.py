from django.http import JsonResponse


def custom_404(request, exception=None):
    return JsonResponse({"detail": "Not found."}, status=404)


def custom_500(request):
    return JsonResponse({"detail": "Internal server error."}, status=500)


def csrf_failure(request, reason=""):
    return JsonResponse(
        {"detail": "CSRF verification failed. Please refresh and try again."},
        status=403,
    )
