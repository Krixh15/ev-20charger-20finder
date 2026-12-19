# EV ChargeShare

A single-origin full-stack EV charging marketplace built with React, Vite, Django REST Framework, and PostgreSQL. Drivers discover both public charging stations (via OpenChargeMap) and approved private host chargers on a unified Leaflet map, reserve hourly slots atomically, and pay via Razorpay. Hosts list chargers, track bookings, view their ledger-backed wallet, and request manual withdrawals approved in Django Admin.

---

## Features

- **Unified charger map**: Interactive Leaflet + OpenStreetMap view combining private host chargers with public stations from OpenChargeMap.
- **Session + CSRF authentication**: Cookie-based DRF `SessionAuthentication` with OTP-verified signup and host approval controls.
- **Atomic hourly booking**: Hourly slot pricing with database row-level locking (`SELECT FOR UPDATE`), temporary booking holds, and platform fee / host earning splits.
- **Razorpay checkout & webhooks**: Server-side order creation, HMAC signature verification, webhook fallback at `/api/webhooks/razorpay/`, and 1-hour cancellation/refund rules.
- **Host dashboard & wallet**: CRUD management for private chargers, ledger-based wallet balance, and withdrawal requests managed via Django Admin.
- **Single-origin deployment**: Vite builds directly into `backend/static/spa/`, served by Django and WhiteNoise behind Gunicorn.

---

## Architecture

```
Browser (React SPA)
    │
    ├── /static/spa/*  ──► WhiteNoise (compiled Vite bundle)
    ├── /api/*         ──► Django REST Framework (Session + CSRF) ──► PostgreSQL / SQLite
    ├── /admin/*       ──► Django Admin (host approval & payouts)
    └── /*             ──► Django spa_index_view (serves backend/static/spa/index.html)
```

---

## Local Development

### Prerequisites

- Python 3.10+
- Node.js 20+
- PostgreSQL (production) or SQLite (default for local development)

### 1. Environment variables

Copy `.env.example` to `.env` at the repository root and fill in the values you need:

```bash
cp .env.example .env
```

With `DEBUG=True` and `DATABASE_URL` left blank, Django automatically uses `backend/db.sqlite3` and logs emails to the console backend.

### 2. Backend setup

```bash
python3 -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r backend/requirements.txt
cd backend
python3 manage.py migrate
python3 manage.py createsuperuser  # optional, for /admin/
python3 manage.py runserver
```

The Django API and Admin run at `http://127.0.0.1:8000`.

### 3. Frontend setup

In a second terminal from the repository root:

```bash
npm install
npm run dev
```

Open `http://localhost:8080`. Vite proxies `/api/*` requests to `http://127.0.0.1:8000`.

---

## Project Structure

```
.
├── client/                  # React + TypeScript + Tailwind SPA (Vite root)
│   ├── components/          # Shared UI & ChargerMap (Leaflet)
│   ├── hooks/               # Auth & theme providers
│   ├── lib/                 # Typed CSRF-aware API client & helpers
│   ├── pages/               # Index, Login, Signup, ChargerDetail, Bookings, HostDashboard, HostWallet
│   ├── App.tsx              # Client-side routes
│   ├── main.tsx
│   └── index.html
├── shared/                  # Shared TypeScript API types
├── public/                  # Static assets (favicon, placeholder, robots.txt)
├── backend/
│   ├── evcharge/            # Settings, env key loading, root URLs, SPA fallback & error handlers
│   ├── accounts/            # Custom user model, OTP signup, session auth, admin overview
│   ├── chargers/            # Private charger CRUD, slot lookup, OpenChargeMap proxy
│   ├── bookings/            # Hourly bookings, Razorpay orders/webhooks, host wallet & withdrawals
│   ├── manage.py
│   └── requirements.txt
├── Procfile                 # Gunicorn web process definition
├── build.sh                 # Production build script (Vite + pip + collectstatic + migrate)
├── render.yaml              # Render Blueprint (web service + PostgreSQL database)
├── .env.example             # Environment variable template
├── package.json
└── vite.config.ts           # Outputs production bundle to backend/static/spa/
```

---

## API Routes

- **Auth (`/api/auth/`)**: `csrf/`, `me/`, `signup/`, `verify-otp/`, `login/`, `logout/`
- **Chargers (`/api/`)**: `chargers/`, `chargers/<id>/`, `chargers/<id>/slots/`, `host/chargers/`, `host/chargers/<id>/`
- **Bookings (`/api/bookings/`)**: `` (list/create), `<id>/create-order/`, `<id>/confirm-payment/`, `<id>/cancel/`
- **Wallet & Webhooks**: `/api/host/wallet/`, `/api/host/wallet/withdraw/`, `/api/webhooks/razorpay/`
- **Admin**: `/admin/`, `/api/admin/overview/`

Any non-`/api/`, non-`/admin/`, non-`/static/` route falls through to `spa_index_view`, which serves `backend/static/spa/index.html` (or returns HTTP `503` if the frontend has not been built yet).

---

## Environment Variables

| Variable | Description |
|---|---|
| `DEBUG` | `True` for local dev, `False` in production |
| `SECRET_KEY` | Required when `DEBUG=False` (use a strong random value) |
| `ALLOWED_HOSTS` | Comma-separated hostnames; required and must not contain `*` when `DEBUG=False` |
| `DATABASE_URL` | PostgreSQL connection string (defaults to SQLite `backend/db.sqlite3` if empty) |
| `RAZORPAY_KEY_ID` | Razorpay API key ID |
| `RAZORPAY_KEY_SECRET` | Razorpay API key secret |
| `RAZORPAY_WEBHOOK_SECRET` | Razorpay webhook signing secret |
| `PLATFORM_FEE_PERCENT` | Platform fee percentage between `0` and `100` (default `10.00`) |
| `OPENCHARGE_API_KEY` | OpenChargeMap API key for public charger discovery |
| `OPENCHARGE_COUNTRY` | ISO country code for OpenChargeMap queries (default `IN`) |
| `EMAIL_BACKEND` | Django email backend (defaults to console backend when empty) |
| `EMAIL_HOST` | SMTP host for OTP and notification emails |
| `EMAIL_PORT` | SMTP port (defaults to `587` when empty) |
| `EMAIL_HOST_USER` | SMTP username |
| `EMAIL_HOST_PASSWORD` | SMTP password |
| `DEFAULT_FROM_EMAIL` | Default sender email address |

---

## Verification & Testing

Run the full check suite from the repository root:

```bash
npm test
npm run typecheck
npm run build
cd backend
python3 manage.py makemigrations --check --dry-run
python3 manage.py collectstatic --noinput
python3 manage.py test
DEBUG=False SECRET_KEY=replace-with-random-secret ALLOWED_HOSTS=example.com python3 manage.py check --deploy
```

---

## Deployment

### Render (Blueprint)

This repository includes `render.yaml`, `build.sh`, and `Procfile`:

1. Push the repository to GitHub/GitLab and create a Blueprint instance on Render using `render.yaml`.
2. Fill in the `sync: false` environment variables (`ALLOWED_HOSTS`, Razorpay keys, `OPENCHARGE_API_KEY`, and SMTP `EMAIL_*` settings).
3. Render runs `./build.sh` (`npm ci && npm run build && pip install -r backend/requirements.txt && python backend/manage.py collectstatic --noinput && python backend/manage.py migrate`) and starts the app with `gunicorn --chdir backend evcharge.wsgi:application`.

> **Reverse-proxy HTTPS note:** When `DEBUG=False`, Django configures `SECURE_PROXY_SSL_HEADER = ('HTTP_X_FORWARDED_PROTO', 'https')`, `SESSION_COOKIE_SECURE = True`, `CSRF_COOKIE_SECURE = True`, and `SECURE_HSTS_SECONDS = 31536000`. `manage.py check --deploy` reports warnings for `SECURE_SSL_REDIRECT` (`security.W008`), `SECURE_HSTS_INCLUDE_SUBDOMAINS` (`security.W005`), and `SECURE_HSTS_PRELOAD` (`security.W021`) because Render terminates TLS and redirects HTTP to HTTPS at the edge proxy. Enable subdomain/preload HSTS flags only once every subdomain serves HTTPS exclusively.
