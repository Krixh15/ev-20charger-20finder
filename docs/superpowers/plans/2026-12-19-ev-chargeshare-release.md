# EV ChargeShare Release Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Unify EV ChargeShare into one deployable React + Django + PostgreSQL marketplace where drivers browse public (free/paid) and private chargers on one map and book private hourly slots with Razorpay, while hosts list chargers, earn into a wallet minus a platform fee, and request manual withdrawals.

**Architecture:** Single-origin web service: Vite builds the React SPA (`client/`) into `backend/static/spa/`, served by Django + WhiteNoise (`backend/`). Django + DRF + PostgreSQL handles session/CSRF auth, OTP signup, Open Charge Map proxy caching, `SELECT FOR UPDATE` booking locks, Razorpay signature/webhook verification, drift-free wallet ledger math, and Django Admin approvals/payouts.

**Tech Stack:** Python 3.11+, Django 4.2+, Django REST Framework, PostgreSQL (`psycopg[binary]`, `dj-database-url`), Razorpay Python SDK, WhiteNoise, Gunicorn, React 18, TypeScript, Vite, Tailwind CSS, Leaflet (`react-leaflet`), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-19-ev-chargeshare-release-design.md`

## Global Constraints

- Public signup accepts only `driver` and `host` roles (`admin` rejected with `400`); admin routes require `is_staff`.
- Currency is INR (`₹`) everywhere; `TIME_ZONE = 'Asia/Kolkata'`, `USE_TZ = True`.
- Booking price is computed server-side from `Charger.price_per_hour` (minimum 30 minutes, maximum 24 hours, `start >= now`); client-submitted amounts are ignored.
- `PLATFORM_FEE_PERCENT` env var defaults to `Decimal("10.00")`; `amount`, `platform_fee`, and `host_earning` snapshot onto `Booking` at creation.
- Unpaid `CREATED` booking holds expire after 15 minutes (`expires_at`).
- Withdrawal requests require `amount >= Decimal("100.00")` and `amount <= withdrawable_balance` (`total_earned - reserved_or_paid_out`); pending bookings (`end > now`) are never withdrawable.
- Zero hardcoded secrets, local paths, `db.sqlite3`, or `backend/venv` in git; `SECRET_KEY` and `ALLOWED_HOSTS` are required when `DEBUG=False`.

## Review Focus

- **Expired checkout hold taken by another driver before delayed payment capture:** `finalize_booking_payment` must reject confirmation with `409 Conflict`, set `status='cancelled'` and `refund_status='requested'`, preserve `razorpay_payment_id`, and never double-book (pinned in Task 5).
- **Concurrent booking requests racing on the same charger slot:** Only one request succeeds (`201`) and the second gets `409 Conflict` under `transaction.atomic()` + `select_for_update()` (pinned in Task 4).
- **Host attempting to withdraw pending future-slot earnings or overdraw via concurrent requests:** `withdrawable_balance` excludes `end > now` bookings, locks the host `User` row, and rejects `< 100.00` or `> withdrawable_balance` (pinned in Task 6).
- **Driver cancelling within 1 hour of `start` or re-paying an already-paid booking:** Cancellation inside 1 hour returns `400`; creating a Razorpay order on a `PAID` booking returns `400` (pinned in Task 5).
- **Open Charge Map timeout/500 or missing `UsageCost`:** `GET /api/chargers/` still returns `200` with `private` chargers, `public: []`, and `public_error: true`, classifying missing cost as `pricing_type: "unknown"` (pinned in Task 3).

---

## File Structure Overview

- **Cleanup & Config:** `.gitignore`, `.env.example`, `Procfile`, `render.yaml`, `build.sh`, `package.json`, `vite.config.ts`, `backend/requirements.txt`, `backend/evcharge/keys.py`, `backend/evcharge/settings.py`, `backend/evcharge/urls.py`, `backend/evcharge/views.py`
- **Accounts (`backend/accounts/`):** `__init__.py`, `models.py`, `serializers.py`, `views.py`, `urls.py`, `tests.py`
- **Chargers (`backend/chargers/`):** `__init__.py`, `models.py`, `migrations/0002_*.py`, `ocm.py`, `serializers.py`, `views.py`, `urls.py`, `admin.py`, `tests.py`
- **Bookings & Wallet (`backend/bookings/`):** `__init__.py`, `models.py`, `migrations/0002_*.py`, `services.py`, `serializers.py`, `views.py`, `urls.py`, `admin.py`, `tests.py`
- **Frontend (`client/`):** `index.html`, `App.tsx`, `lib/api.ts`, `lib/booking.ts`, `hooks/use-auth.tsx`, `components/Navbar.tsx`, `components/ChargerMap.tsx`, `pages/Index.tsx`, `pages/Login.tsx`, `pages/Signup.tsx`, `pages/ChargerDetail.tsx`, `pages/Bookings.tsx`, `pages/HostDashboard.tsx`, `pages/HostWallet.tsx`

---

### Task 1: Repo Cleanup, Package Pruning & Production Config

**Files:**
- Delete: `server/` (entire dir), `netlify/` (entire dir), `netlify.toml`, `index.html` (root), `pnpm-lock.yaml`, `backend/venv/`, `backend/db.sqlite3`, `backend/chargers/management/commands/cycle_chargers.py`, `backend/templates/` (replaced by React SPA except keeping or deleting unused HTML templates), all 47 unused files in `client/components/ui/` (keeping only `button.tsx`, `dropdown-menu.tsx`, `mode-toggle.tsx`), `client/hooks/use-toast.ts`, `client/hooks/use-mobile.tsx`, `client/components/ui/use-toast.ts`
- Create: `.gitignore`, `backend/accounts/__init__.py`, `backend/chargers/__init__.py`, `backend/bookings/__init__.py`
- Modify: `package.json`, `vite.config.ts`, `backend/requirements.txt`, `backend/evcharge/keys.py`, `backend/evcharge/settings.py`

**Interfaces:**
- Produces: Django settings constants `PLATFORM_FEE_PERCENT: Decimal`, `RAZORPAY_WEBHOOK_SECRET: str`, `OPENCHARGE_API_KEY: str`, `OPENCHARGE_COUNTRY: str`, `SPA_DIR: Path` (`BASE_DIR / "static" / "spa"`).
- Produces: Vite dev proxy `/api` -> `http://127.0.0.1:8000` and build `outDir` -> `backend/static/spa`.

- [ ] **Step 1: Add `.gitignore`, app `__init__.py` files, and remove dead repo artifacts**

Remove `server/`, `netlify/`, `netlify.toml`, `index.html`, `pnpm-lock.yaml`, `backend/venv/`, `backend/db.sqlite3`, `backend/chargers/management/commands/cycle_chargers.py`, tracked `*.pyc`, `backend/templates/`, the 47 unused `client/components/ui/*.tsx` files (keep `button.tsx`, `dropdown-menu.tsx`, `mode-toggle.tsx`), `client/hooks/use-toast.ts`, and `client/hooks/use-mobile.tsx`. Create `.gitignore` covering `node_modules/`, `.venv/`, `venv/`, `*.pyc`, `__pycache__/`, `.env`, `db.sqlite3`, `backend/staticfiles/`, `backend/static/spa/`, `dist/`. Add empty `__init__.py` in `backend/accounts/`, `backend/chargers/`, and `backend/bookings/`.

- [ ] **Step 2: Prune `package.json` and update `vite.config.ts`**

Remove the 46 unused npm packages from `package.json` (keeping `react`, `react-dom`, `react-router-dom`, `leaflet`, `react-leaflet`, `@radix-ui/react-dropdown-menu`, `@radix-ui/react-slot`, `class-variance-authority`, `clsx`, `tailwind-merge`, `lucide-react`, `tailwindcss`, `tailwindcss-animate`, `autoprefixer`, `postcss`, `@vitejs/plugin-react-swc`, `vite`, `vitest`, `typescript`, `@types/react`, `@types/react-dom`, `@types/node`, `prettier`). Update `vite.config.ts` to set `build.outDir` to `path.resolve(__dirname, "backend/static/spa")` and `server.proxy: { "/api": "http://127.0.0.1:8000" }`.

- [ ] **Step 3: Update `backend/requirements.txt`, `backend/evcharge/keys.py`, and `backend/evcharge/settings.py`**

Add `djangorestframework>=3.15`, `requests>=2.31`, `psycopg[binary]>=3.2`, `dj-database-url>=2.2` to `backend/requirements.txt`. In `keys.py`, require `SECRET_KEY` and explicit `ALLOWED_HOSTS` when `DEBUG` is `False` (raising `RuntimeError` if missing), and load `PLATFORM_FEE_PERCENT` (default `"10.00"`), `RAZORPAY_WEBHOOK_SECRET`, `OPENCHARGE_API_KEY`, and `OPENCHARGE_COUNTRY` (default `"IN"`). In `settings.py`, add `'rest_framework'`, configure `REST_FRAMEWORK` with `SessionAuthentication`, configure `DATABASES['default']` via `dj_database_url.config(default=f"sqlite:///{BASE_DIR / 'db.sqlite3'}")`, set `TIME_ZONE = 'Asia/Kolkata'`, and remove `GOOGLE_MAPS_API_KEY`.

- [ ] **Step 4: Run baseline checks**

Run: `cd backend && python3 manage.py check && python3 manage.py test`
Expected: `System check identified no issues` and `Found 2 test(s)... OK` (from `accounts/tests.py` now discovered automatically).

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "chore: unify repo structure, prune dead starter code, and harden settings"
```

---

### Task 2: Secure Auth & OTP API (`accounts`)

**Files:**
- Create: `backend/accounts/serializers.py`
- Modify: `backend/accounts/views.py`, `backend/accounts/urls.py`, `backend/evcharge/urls.py`, `backend/evcharge/views.py`
- Test: `backend/accounts/tests.py`

**Interfaces:**
- Produces HTTP endpoints:
  - `GET /api/auth/csrf/` -> `200 {"csrfToken": "<token>"}` (sets CSRF cookie)
  - `GET /api/auth/me/` -> `200 {"user": {"id", "email", "name", "role", "is_approved", "is_staff"}}` or `401`
  - `POST /api/auth/signup/` (`{name, email, password, role}`) -> `200 {"message": "OTP sent"}` (`role` must be `"driver"` or `"host"`)
  - `POST /api/auth/verify-otp/` (`{email, otp}`) -> `201 {"user": ...}` (logs user in; hosts start with `is_approved=False`)
  - `POST /api/auth/login/` (`{email, password}`) -> `200 {"user": ...}` (allows unapproved hosts to log in; rejects `is_active=False`)
  - `POST /api/auth/logout/` -> `200 {"status": "ok"}`

- [ ] **Step 1: Write failing tests in `backend/accounts/tests.py`**

```python
def test_signup_rejects_admin_role(self):
    res = self.client.post("/api/auth/signup/", {
        "name": "Mallory", "email": "m@example.com", "password": "StrongPassword1!", "role": "admin"
    }, format="json")
    self.assertEqual(res.status_code, 400)

def test_otp_locks_out_after_five_wrong_attempts(self):
    # signup driver, submit wrong OTP 5 times -> 400, 6th attempt even with real OTP fails -> 400
    ...

def test_unapproved_host_can_login_with_is_approved_false(self):
    User.objects.create_user(username="h@example.com", email="h@example.com", password="StrongPassword1!", role=User.ROLE_HOST, is_approved=False)
    res = self.client.post("/api/auth/login/", {"email": "h@example.com", "password": "StrongPassword1!"}, format="json")
    self.assertEqual(res.status_code, 200)
    self.assertFalse(res.data["user"]["is_approved"])

def test_admin_summary_rejects_non_staff(self):
    # driver/host hitting /api/admin/overview/ or non-staff checks -> 403
    ...
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd backend && python3 manage.py test accounts`
Expected: FAIL (404 / missing `/api/auth/` routes).

- [ ] **Step 3: Implement `serializers.py`, `views.py`, `urls.py` in `accounts/` and wire `/api/auth/`**

In `accounts/serializers.py`, define `SignupSerializer` (validates `role in ('driver', 'host')`, normalized email uniqueness, `validate_password`) and `UserSerializer`. In `accounts/views.py`, implement `csrf_token_view`, `me_view`, `signup_view` (generate OTP via `f"{secrets.randbelow(900000) + 100000}"`, store `make_password(password)`, `otp_hash` or constant-time `secrets.compare_digest`, `expires_at` = +10 min, `attempts = 0` in `request.session['pending_signup']`), `verify_otp_view` (enforce `email` match, expiry, max 5 attempts, create user with hashed password directly without saving raw password in session, `is_approved = (role != 'host')`, log in via `login()`), `login_view` (authenticate `is_active` user regardless of `is_approved`), and `logout_view`. Remove the old insecure HTML `signup_view` / `login_view` / `admin_dashboard` from `evcharge/views.py`.

- [ ] **Step 4: Run tests to verify pass**

Run: `cd backend && python3 manage.py test accounts`
Expected: PASS (all auth & OTP security tests green).

- [ ] **Step 5: Commit**

```bash
git add backend/accounts backend/evcharge/urls.py backend/evcharge/views.py
git commit -m "feat(accounts): add secure DRF session auth and hardened OTP signup"
```

---

### Task 3: Unified Chargers API, Host Charger CRUD & OCM Proxy (`chargers`)

**Files:**
- Create: `backend/chargers/ocm.py`, `backend/chargers/serializers.py`
- Modify: `backend/chargers/models.py`, `backend/chargers/views.py`, `backend/chargers/urls.py`, `backend/chargers/admin.py`, `backend/bookings/management/commands/seed_data.py`, `backend/evcharge/urls.py`
- Create migration: `backend/chargers/migrations/0002_hourly_pricing_and_active_flag.py`
- Test: `backend/chargers/tests.py`

**Interfaces:**
- Consumes: `accounts.User` (`role`, `is_approved`).
- Produces model: `Charger` with `price_per_hour: DecimalField(max_digits=8, decimal_places=2)` (replaces `price_per_kwh`), `is_active: BooleanField(default=True)`, `is_approved: BooleanField(default=False)`.
- Produces helper: `fetch_public_chargers(lat: float | None, lng: float | None, distance_km: int) -> tuple[list[dict], bool]` returning `(items, public_error)` where each item has `id, title, address, town, lat, lng, pricing_type ("free"|"paid"|"unknown"), usage_cost, connections`.
- Produces HTTP endpoints:
  - `GET /api/chargers/?lat=&lng=&distance_km=&plug=&pricing=` -> `200 {"private": [...], "public": [...], "public_error": bool}`
  - `GET /api/chargers/<id>/` -> `200` approved active charger detail
  - `GET /api/chargers/<id>/slots/?date=YYYY-MM-DD` -> `200 {"date": "...", "busy_slots": [{"start": iso, "end": iso}]}`
  - `GET/POST /api/host/chargers/` and `PATCH/DELETE /api/host/chargers/<id>/`

- [ ] **Step 1: Write failing tests in `backend/chargers/tests.py`**

```python
def test_chargers_api_returns_private_when_ocm_fails(self):
    # mock requests.get to raise Timeout -> 200 with private chargers, public=[], public_error=True
    ...

def test_ocm_usage_cost_classification(self):
    # Free -> "free", "Rs 15/kWh" -> "paid", None/empty -> "unknown"
    ...

def test_unapproved_host_can_save_draft_but_cannot_publish_or_activate(self):
    # host with is_approved=False creates charger -> is_approved=False, absent from GET /api/chargers/
    ...

def test_approved_charger_address_change_resets_approval(self):
    # approved host edits address/lat/lng -> is_approved becomes False; editing price_per_hour keeps True
    ...
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd backend && python3 manage.py test chargers`
Expected: FAIL.

- [ ] **Step 3: Update `Charger` model, create migration, implement `ocm.py`, `serializers.py`, `views.py`, `urls.py`**

Rename `price_per_kwh` to `price_per_hour` (default `Decimal("50.00")`), add `is_active = models.BooleanField(default=True)`, drop `status` / `status_changed_at` / `set_status` (compute `is_busy_now` dynamically via `bookings.filter(status='paid', start__lte=now, end__gt=now).exists()`). In `ocm.py`, call Open Charge Map with `timeout=8`, cache for 300s keyed by `f"ocm:{round(lat, 1)}:{round(lng, 1)}:{distance_km}"` (or `"ocm:IN"` when omitted), classify `pricing_type`, and catch `requests.RequestException` to return `([], True)`. Update `seed_data.py` to use `price_per_hour`.

- [ ] **Step 4: Run tests to verify pass**

Run: `cd backend && python3 manage.py test chargers`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/chargers backend/bookings/management/commands/seed_data.py backend/evcharge/urls.py
git commit -m "feat(chargers): add unified charger + OCM proxy API and host CRUD"
```

---

### Task 4: Atomic Hourly Booking & Fee-Split Creation (`bookings`)

**Files:**
- Create: `backend/bookings/services.py`, `backend/bookings/serializers.py`
- Modify: `backend/bookings/models.py`, `backend/bookings/views.py`, `backend/bookings/urls.py`, `backend/evcharge/urls.py`
- Create migration: `backend/bookings/migrations/0002_booking_fees_expiry_refunds.py`
- Test: `backend/bookings/tests.py`

**Interfaces:**
- Consumes: `chargers.models.Charger` (`price_per_hour`, `is_approved`, `is_active`, `host`), `settings.PLATFORM_FEE_PERCENT`.
- Produces fields on `Booking`: `platform_fee: DecimalField(8, 2)`, `host_earning: DecimalField(8, 2)`, `expires_at: DateTimeField(null=True, blank=True)`, `refund_status: CharField` (`none|requested|refunded`), `razorpay_refund_id: CharField`.
- Produces service: `create_booking_atomic(driver: User, charger_id: int, start: datetime, end: datetime) -> Booking` (raises `ValidationError` or `ConflictError`).
- Produces HTTP endpoints:
  - `GET /api/bookings/` -> driver's bookings (or host's incoming bookings when `?scope=host`)
  - `POST /api/bookings/` (`{charger_id, start, end}`) -> `201 {"booking": ...}` or `409 {"detail": "..."}`

- [ ] **Step 1: Write failing tests in `backend/bookings/tests.py`**

```python
def test_server_ignores_client_amount_and_computes_fee_split(self):
    # 2h at ₹120/hr, 10% fee -> amount=240.00, platform_fee=24.00, host_earning=216.00 even if client sends amount=1
    ...

def test_booking_rejects_unapproved_paused_self_or_short_slots(self):
    # unapproved charger -> 404/400; paused -> 400; host booking own charger -> 400; 15m slot -> 400
    ...

def test_expired_unpaid_booking_does_not_block_new_booking(self):
    # Booking(status='created', expires_at=now - 1m) allows new booking for same window -> 201
    ...

def test_concurrent_booking_allows_only_one(self):
    # Two calls to create_booking_atomic in threads (or serialized lock test) -> 1 succeeds, 1 raises ConflictError
    ...
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd backend && python3 manage.py test bookings`
Expected: FAIL.

- [ ] **Step 3: Implement `Booking` migration, `create_booking_atomic`, and `/api/bookings/` views**

In `services.py`, implement `create_booking_atomic`: inside `transaction.atomic()`, call `Charger.objects.select_for_update().get(pk=charger_id, is_approved=True, is_active=True)`, validate `driver != charger.host`, `start >= now`, `end > start`, `1800 <= (end - start).total_seconds() <= 86400`, check overlaps where `Q(status=Booking.STATUS_PAID) | Q(status=Booking.STATUS_CREATED, expires_at__gt=now)`, calculate `gross_amount`, `platform_fee`, `host_earning` with `ROUND_HALF_UP`, and save `expires_at = now + timedelta(minutes=15)`.

- [ ] **Step 4: Run tests to verify pass**

Run: `cd backend && python3 manage.py test bookings`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/bookings backend/evcharge/urls.py
git commit -m "feat(bookings): add atomic hourly booking creation and platform fee split"
```

---

### Task 5: Razorpay Checkout, Webhook Fallback & Cancellation (`bookings`)

**Files:**
- Modify: `backend/bookings/services.py`, `backend/bookings/views.py`, `backend/bookings/urls.py`, `backend/bookings/admin.py`
- Test: `backend/bookings/tests.py`

**Interfaces:**
- Produces services:
  - `create_razorpay_order_for_booking(booking: Booking) -> dict` (`{"order_id", "amount_paise", "key_id", "dummy_mode"}`)
  - `finalize_booking_payment(booking_id: int, payment_id: str, order_id: str, signature: str | None = None, verify_signature: bool = True) -> Booking`
  - `cancel_paid_booking(booking: Booking, actor: User) -> Booking`
- Produces HTTP endpoints:
  - `POST /api/bookings/<id>/create-order/` -> `200` (or `400` if already `paid`/expired/cancelled)
  - `POST /api/bookings/<id>/confirm-payment/` (`{razorpay_payment_id, razorpay_order_id, razorpay_signature}`) -> `200` or `409`
  - `POST /api/bookings/<id>/cancel/` -> `200` or `400`
  - `POST /api/webhooks/razorpay/` -> `200` (signature-verified via `X-Razorpay-Signature` + `RAZORPAY_WEBHOOK_SECRET`)

- [ ] **Step 1: Write failing tests in `backend/bookings/tests.py`**

```python
def test_confirm_payment_rejects_unauthenticated_wrong_user_or_bad_signature(self):
    ...

def test_create_order_rejects_already_paid_booking_and_uses_decimal_paise(self):
    # amount=Decimal("19.99") -> amount_paise=1999; paid booking -> 400
    ...

def test_expired_hold_taken_by_other_driver_requests_refund(self):
    # booking A hold expires -> driver B creates PAID booking -> driver A payment arrives -> 409, A status='cancelled', refund_status='requested'
    ...

def test_cancel_before_one_hour_requests_refund_and_within_one_hour_rejected(self):
    # start = now + 2h -> 200 status='cancelled', refund_status='requested'; start = now + 30m -> 400
    ...

def test_razorpay_webhook_marks_paid_idempotently(self):
    # signed payment.captured payload marks PAID; replay returns 200 without duplicating side effects
    ...
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd backend && python3 manage.py test bookings`
Expected: FAIL.

- [ ] **Step 3: Implement `services.py`, payment/webhook/cancel endpoints, and `BookingAdmin` refund actions**

Remove the old `@csrf_exempt` unverified `payment_callback`. Ensure dummy payment mode is permitted only when `settings.DEBUG` is `True` and Razorpay keys are empty. Add `mark_refunded` action to `BookingAdmin` setting `refund_status = Booking.REFUND_REFUNDED`.

- [ ] **Step 4: Run tests to verify pass**

Run: `cd backend && python3 manage.py test bookings`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/bookings
git commit -m "feat(bookings): verify Razorpay signatures, add webhook fallback and 1h cancellation"
```

---

### Task 6: Host Wallet Ledger, Withdrawal Requests & Admin Payouts (`bookings`)

**Files:**
- Modify: `backend/bookings/models.py`, `backend/bookings/services.py`, `backend/bookings/serializers.py`, `backend/bookings/views.py`, `backend/bookings/urls.py`, `backend/bookings/admin.py`
- Create migration: `backend/bookings/migrations/0003_withdrawal_request.py`
- Test: `backend/bookings/tests.py`

**Interfaces:**
- Produces model: `WithdrawalRequest` (`host`, `amount`, `payout_method` (`upi|bank`), `payout_destination`, `status` (`pending|paid|rejected`), `admin_note`, `created_at`, `processed_at`).
- Produces helpers:
  - `get_host_wallet_summary(host: User) -> dict` (`pending_balance`, `withdrawable_balance`, `total_earned`, `reserved_or_paid_out`)
  - `create_withdrawal_request(host: User, amount: Decimal, payout_method: str, payout_destination: str) -> WithdrawalRequest`
- Produces HTTP endpoints:
  - `GET /api/host/wallet/` -> `200 {"summary": {...}, "withdrawals": [...]}`
  - `POST /api/host/wallet/withdraw/` (`{amount, payout_method, payout_destination}`) -> `201 {"withdrawal": ..., "summary": ...}`

- [ ] **Step 1: Write failing tests in `backend/bookings/tests.py`**

```python
def test_withdrawal_excludes_pending_future_bookings_and_prevents_overdraw(self):
    # paid booking ending in +2h -> pending_balance=90.00, withdrawable_balance=0.00; withdraw 100 -> 400
    # paid booking ended -1h (amount 200, host_earning 180) -> withdraw 150 -> 201, remaining withdrawable=30.00; second withdraw 50 -> 400
    ...

def test_rejected_withdrawal_releases_balance_and_minimum_100_enforced(self):
    # withdraw 99.99 -> 400; admin marks pending 100 rejected -> withdrawable_balance restores by 100
    ...
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd backend && python3 manage.py test bookings`
Expected: FAIL.

- [ ] **Step 3: Implement `WithdrawalRequest` model, migration, wallet summary/creation service, endpoints, and Admin actions**

Inside `create_withdrawal_request`, run `with transaction.atomic():`, lock `User.objects.select_for_update().get(pk=host.pk)`, verify `host.role == User.ROLE_HOST`, compute `withdrawable_balance` excluding `status='cancelled'`, check `amount >= Decimal("100.00")` and `amount <= withdrawable_balance`, and create `WithdrawalRequest`. Add `mark_paid` and `mark_rejected` actions in `bookings/admin.py` that stamp `processed_at = timezone.now()`.

- [ ] **Step 4: Run tests to verify pass**

Run: `cd backend && python3 manage.py test`
Expected: PASS across `accounts`, `chargers`, and `bookings`.

- [ ] **Step 5: Commit**

```bash
git add backend/bookings
git commit -m "feat(wallet): add host wallet ledger, withdrawal requests, and admin payout actions"
```

---

### Task 7: Frontend API Client, Auth Context & Navigation Shell (`client/`)

**Files:**
- Create: `client/lib/api.ts`, `client/hooks/use-auth.tsx`, `client/components/Navbar.tsx`, `client/pages/Login.tsx`, `client/pages/Signup.tsx`, `client/lib/api.spec.ts`
- Modify: `client/index.html`, `client/App.tsx`, `shared/api.ts`

**Interfaces:**
- Consumes: `/api/auth/csrf/`, `/api/auth/me/`, `/api/auth/signup/`, `/api/auth/verify-otp/`, `/api/auth/login/`, `/api/auth/logout/`.
- Produces: shared types in `shared/api.ts` (`AuthUser`, `PrivateCharger`, `PublicCharger`, `ChargersApiResponse`, `BookingItem`, `WalletSummary`, `WithdrawalItem`), `apiFetch<T>(path, options)` helper that auto-attaches `X-CSRFToken` for unsafe methods and sends `credentials: "include"`, and `useAuth()` hook.

- [ ] **Step 1: Write failing test in `client/lib/api.spec.ts`**

```ts
it("attaches X-CSRFToken on POST requests and includes credentials", async () => {
  // mock fetch and document.cookie = "csrftoken=abc123" -> assert header X-CSRFToken: abc123 and credentials: "include"
});
```

- [ ] **Step 2: Run test to verify failure**

Run: `npm test`
Expected: FAIL (`client/lib/api` not found).

- [ ] **Step 3: Implement `shared/api.ts`, `client/lib/api.ts`, `use-auth.tsx`, `Navbar.tsx`, `Login.tsx`, `Signup.tsx`, and update `client/App.tsx` + `client/index.html`**

Add `<script src="https://checkout.razorpay.com/v1/checkout.js"></script>` to `client/index.html`. Implement two-step OTP signup in `Signup.tsx` (Driver / Host role selector only) and login in `Login.tsx`. Wire routes `/`, `/login`, `/signup`, `/chargers/:id`, `/bookings`, `/host`, `/host/wallet`, and `*` (`NotFound`).

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add shared/api.ts client/
git commit -m "feat(client): add typed CSRF API client, auth context, and login/signup pages"
```

---

### Task 8: Unified Map & Driver Booking + Razorpay Checkout UI (`client/`)

**Files:**
- Create: `client/lib/booking.ts`, `client/lib/booking.spec.ts`, `client/pages/ChargerDetail.tsx`, `client/pages/Bookings.tsx`
- Modify: `client/components/ChargerMap.tsx`, `client/pages/Index.tsx`

**Interfaces:**
- Consumes: `GET /api/chargers/`, `GET /api/chargers/<id>/`, `GET /api/chargers/<id>/slots/`, `POST /api/bookings/`, `POST /api/bookings/<id>/create-order/`, `POST /api/bookings/<id>/confirm-payment/`, `POST /api/bookings/<id>/cancel/`.
- Produces: `estimateBookingTotal(startIso: string, endIso: string, pricePerHour: number): { hours: number; totalInr: number } | null` and interactive map + booking + checkout pages.

- [ ] **Step 1: Write failing test in `client/lib/booking.spec.ts`**

```ts
it("computes hourly booking estimates and rejects sub-30m windows", () => {
  expect(estimateBookingTotal("2026-12-20T10:00", "2026-12-20T11:30", 120)).toEqual({ hours: 1.5, totalInr: 180 });
  expect(estimateBookingTotal("2026-12-20T10:00", "2026-12-20T10:15", 120)).toBeNull();
});
```

- [ ] **Step 2: Run test to verify failure**

Run: `npm test`
Expected: FAIL.

- [ ] **Step 3: Implement `ChargerMap.tsx`, `Index.tsx`, `booking.ts`, `ChargerDetail.tsx`, and `Bookings.tsx`**

In `ChargerMap.tsx`, support geolocation/city centering, refetching `/api/chargers/?lat=...&lng=...` on map `moveend`, filter pills (`All`, `Private (Bookable)`, `Public Free`, `Public Paid`) and plug filter, clear visual markers for private vs. public free/paid/unknown, a non-blocking banner if `public_error` is true, and "Book Slot" links to `/chargers/:id` on private chargers. In `ChargerDetail.tsx`, display busy slots for the chosen date, time pickers, live INR estimate, booking creation, and Razorpay modal (plus a visible dummy-confirm button when `dummy_mode: true`). In `Bookings.tsx`, show bookings with "Complete Payment" (`created`) and "Cancel Booking" (`paid` and `> 1h` before `start`).

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add client/
git commit -m "feat(client): add unified public/private charger map, hourly booking, and Razorpay UI"
```

---

### Task 9: Host Dashboard, Charger Form & Wallet Withdrawal UI (`client/`)

**Files:**
- Create: `client/pages/HostDashboard.tsx`, `client/pages/HostWallet.tsx`
- Modify: `client/App.tsx`

**Interfaces:**
- Consumes: `GET/POST /api/host/chargers/`, `PATCH/DELETE /api/host/chargers/<id>/`, `GET /api/bookings/?scope=host`, `GET /api/host/wallet/`, `POST /api/host/wallet/withdraw/`.

- [ ] **Step 1: Write failing test in `client/lib/api.spec.ts` for wallet/withdrawal formatting & validation helper**

```ts
it("validates minimum ₹100 withdrawal and caps at withdrawable balance", () => {
  expect(canRequestWithdrawal(99, 500)).toBe(false);
  expect(canRequestWithdrawal(501, 500)).toBe(false);
  expect(canRequestWithdrawal(250, 500)).toBe(true);
});
```

- [ ] **Step 2: Run test to verify failure**

Run: `npm test`
Expected: FAIL.

- [ ] **Step 3: Implement `HostDashboard.tsx` and `HostWallet.tsx`**

In `HostDashboard.tsx`, show a prominent "Pending Admin Approval" notice when `!user.is_approved`, let hosts create/edit chargers (`title`, `address`, `lat`, `lng`, `plug_type`, `price_per_hour`, `description`, `photo_url`), toggle `is_active` pause/resume, and review incoming bookings. In `HostWallet.tsx`, display `Pending (upcoming slots)`, `Withdrawable Balance`, and `Total Earned`, plus a withdrawal form (`amount >= 100`, `payout_method` `upi`/`bank`, `payout_destination`) and withdrawal history table with status badges (`pending`, `paid`, `rejected`).

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add client/
git commit -m "feat(client): add host charger management and wallet withdrawal pages"
```

---

### Task 10: Single-Origin SPA Serving, Deployment Config & End-to-End Verification

**Files:**
- Create: `Procfile`, `build.sh`, `render.yaml`, `.env.example`
- Modify: `backend/evcharge/urls.py`, `backend/evcharge/views.py`, `README.md`
- Test: `backend/evcharge/tests.py`

**Interfaces:**
- Produces: catch-all `re_path(r"^(?!api/|admin/|static/).*$", spa_index_view)` serving `settings.SPA_DIR / "index.html"`.

- [ ] **Step 1: Write failing test in `backend/evcharge/tests.py`**

```python
def test_non_api_route_serves_spa_and_unknown_api_returns_404(self):
    # create temp SPA index.html -> GET /bookings returns 200 HTML; GET /api/does-not-exist/ returns 404 JSON
    ...
```

- [ ] **Step 2: Run test to verify failure**

Run: `cd backend && python3 manage.py test evcharge`
Expected: FAIL.

- [ ] **Step 3: Add `spa_index_view`, deployment files (`Procfile`, `build.sh`, `render.yaml`, `.env.example`), and update `README.md`**

`build.sh` runs `npm ci && npm run build && pip install -r backend/requirements.txt && python backend/manage.py collectstatic --noinput && python backend/manage.py migrate`. `Procfile` runs `web: gunicorn --chdir backend evcharge.wsgi:application`. Document real env vars (`SECRET_KEY`, `DEBUG`, `ALLOWED_HOSTS`, `DATABASE_URL`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `PLATFORM_FEE_PERCENT`, `OPENCHARGE_API_KEY`, `EMAIL_*`) in `.env.example` and `README.md`.

- [ ] **Step 4: Run full verification suite**

Run:
```bash
npm install
npm test
npm run typecheck
npm run build
cd backend && python3 manage.py test
cd backend && DEBUG=False SECRET_KEY=test-only ALLOWED_HOSTS=example.com python3 manage.py check --deploy
```
Expected: All JS and Django tests pass, `vite build` writes `backend/static/spa/index.html`, and `manage.py check --deploy` succeeds with no critical security errors.

- [ ] **Step 5: Commit**

```bash
git add Procfile build.sh render.yaml .env.example README.md backend/evcharge
git commit -m "chore(deploy): serve React SPA from Django and add production deploy config"
```

---

## Self-Review Check

- **Spec coverage:** Auth/OTP hardening & host approval flow -> Task 2 & 3; Public (free/paid/unknown) + Private unified map -> Task 3 & 8; Hourly pricing & atomic `SELECT FOR UPDATE` booking -> Task 4; Razorpay signature + webhook + expired-hold race + 1h cancellation -> Task 5; Drift-free wallet ledger + manual withdrawal requests + Admin actions -> Task 6 & 9; Repo cleanup, PostgreSQL/deploy config, single-origin SPA -> Task 1 & 10.
- **Consistency:** `Charger.price_per_hour`, `Charger.is_active`, `Booking.platform_fee`, `Booking.host_earning`, `Booking.expires_at`, `Booking.refund_status`, `WithdrawalRequest`, and all `/api/*` paths match identically across backend tasks, frontend tasks, and `shared/api.ts`.
