from django.conf import settings
from django.http import HttpResponse, JsonResponse
from django.views.decorators.http import require_safe


@require_safe
def spa_index_view(request):
    index_path = settings.SPA_DIR / "index.html"
    try:
        html = index_path.read_text(encoding="utf-8")
    except OSError:
        return JsonResponse(
            {
                "detail": (
                    "Frontend build not found. Run 'npm run build' to generate "
                    "backend/static/spa/index.html."
                )
            },
            status=503,
        )
    return HttpResponse(html, content_type="text/html; charset=utf-8")


def custom_404(request, exception=None):
    return JsonResponse({"detail": "Not found."}, status=404)


def custom_500(request):
    return JsonResponse({"detail": "Internal server error."}, status=500)


def csrf_failure(request, reason=""):
    return JsonResponse(
        {"detail": "CSRF verification failed. Please refresh and try again."},
        status=403,
    )
