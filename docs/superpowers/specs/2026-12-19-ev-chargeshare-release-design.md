# EV ChargeShare Release-Ready Design

**Goal:** Unify EV ChargeShare into one secure, deployable marketplace where EV drivers discover public (free and paid) and private chargers on one map and book private slots with Razorpay, while hosts list chargers, earn into an in-app wallet minus a platform fee, and request withdrawals.

**Scope size:** Project (4 connected subsystems unified into one deployable app: repo cleanup, Django API + booking/wallet backend, React SPA frontend, production deploy config).

---

## 1. Intent & User Flows

- **EV Driver:** Opens the interactive map, sees both public chargers (free and paid, via Open Charge Map) and private host chargers, filters by free/paid/private and plug type, picks an hourly slot on an approved private charger, pays in INR via Razorpay, and tracks/cancels upcoming bookings.
- **Charger Host:** Registers with OTP verification (`host` role), waits for admin approval, adds and edits private chargers with hourly pricing (`price_per_hour`) and map coordinates, views incoming bookings, checks **pending** vs. **withdrawable** wallet earnings, and submits withdrawal requests (UPI/bank details).
- **Platform Operator (Admin):** Uses Django Admin to approve hosts and chargers, adjust `PLATFORM_FEE_PERCENT`, review withdrawal requests, send manual payouts via Razorpay/bank, and mark requests `paid` or `rejected` (and process cancellation refunds).

### Non-Goals & Anti-Goals

- **Non-goals for v1:** Automated bank transfers (RazorpayX payouts), OCPP smart-charger hardware integration, real-time chat, or per-kWh live metering.
- **Anti-goals:** Never trust client-supplied prices or roles, never allow double-booked slots under concurrent requests, never credit withdrawable host balance before a paid slot finishes, and never commit live API keys, databases, or virtualenvs.

---

## 2. Approaches Considered

1. **All-in-one Django + Leaflet (HTML templates)** — Lowest initial coding effort by dropping React/Express and adding Leaflet + wallet views to Django templates. *Rejected:* multi-page reloads degrade map browsing/filtering, and we already have a React + Leaflet base in `client/` matching `README.md`.
2. **React SPA (`client/`) + Django REST API (`backend/`) + PostgreSQL (Selected)** — Unify onto one backend (Django + DRF) serving a built React SPA via WhiteNoise (single origin, HTTP-only session cookies + CSRF), deleting `server/`, `netlify/`, and unused starter template files. *Picked:* matches real-world platforms (PlugShare/EVmatch), gives drivers a smooth map-first booking/Razorpay experience, and isolates all money, locking, and admin workflows in Django + PostgreSQL.

---

## 3. Architecture & Key Decisions

### Single-Origin Deployment & Auth (Builder Calls)
- **Single deployable unit:** Vite builds the React SPA into `backend/static/spa/` (with `index.html` served by Django's catch-all route for non-`/api/` and non-`/admin/` paths). In local dev, Vite proxies `/api/*` to Django (`127.0.0.1:8000`). *Call:* Eliminates CORS complexity and keeps auth in HTTP-only session cookies (`SessionAuthentication` + CSRF).
- **Database & Time Zone:** PostgreSQL in production via `DATABASE_URL` (`dj-database-url` or `psycopg[binary]`); SQLite only for local dev/tests. `TIME_ZONE = 'Asia/Kolkata'`, `USE_TZ = True`, API exchanges ISO-8601 UTC/offset timestamps.
- **Secrets:** Require `SECRET_KEY` when `DEBUG=False`; require `ALLOWED_HOSTS` explicitly; remove hardcoded Google Maps key, `db.sqlite3`, `backend/venv/`, `.pyc` files, `server/`, `netlify/`, and unused starter UI components/packages.

### Security & Account Policy (Audited Fixes + Builder Calls)
- **Public signup:** Only `driver` and `host` roles accepted; `admin` rejected with `400`. `admin_dashboard` / admin APIs require `is_staff`.
- **OTP verification:** 6-digit code via `secrets.randbelow`, 10-minute expiry, max 5 failed attempts before invalidating OTP, password hashed with `make_password` (never stored plaintext in session).
- **Host approval & charger edits (Call):** Unapproved hosts (`role='host'`, `is_approved=False`) *can* log in to view a "Pending Admin Approval" status and save draft chargers (`is_approved=False`), which stay hidden from search and unbookable until an admin approves both the host and charger in Django Admin. Editing `title`, `description`, `price_per_hour`, `photo_url`, or `is_active` keeps an approved charger live (without changing existing bookings' snapshotted prices); changing `address`, `lat`, or `lng` resets `is_approved=False` for re-approval.

### Pricing, Atomic Booking & Razorpay
- **Pricing & Pause Control (Call):** Replace `Charger.price_per_kwh` with `Charger.price_per_hour` (`DecimalField(max_digits=8, decimal_places=2)`, must be `> 0`) and add `Charger.is_active` (`BooleanField(default=True)`) so hosts can pause new bookings without cancelling existing paid slots. Bookings operate 24/7 on approved, active chargers for any window `>= 30 minutes` and `<= 24 hours` with `start >= now` and `end > start`. Expose `GET /api/chargers/<id>/slots/?date=YYYY-MM-DD` for busy intervals on that day.
- **Server-calculated fee split:**
  - `gross_amount = ((end - start).total_seconds() / 3600) * price_per_hour`, rounded to `0.01` (`ROUND_HALF_UP`).
  - `platform_fee = (gross_amount * PLATFORM_FEE_PERCENT / 100)`, rounded to `0.01` (`PLATFORM_FEE_PERCENT` env var, default `Decimal("10.00")`).
  - `host_earning = gross_amount - platform_fee`.
  - All three (`amount`, `platform_fee`, `host_earning`) are persisted on `Booking` at creation so later fee changes never alter past bookings.
- **Concurrency & unpaid holds:**
  - `create_booking` runs inside `transaction.atomic()`, locks the approved, active `Charger` (`select_for_update().get(pk=charger_id, is_approved=True, is_active=True)`), rejects if `charger.host == request.user`, and checks overlapping bookings where `status == PAID` or (`status == CREATED` and `expires_at > now`).
  - Unpaid `CREATED` bookings expire after 15 minutes (`expires_at = now + timedelta(minutes=15)`).
  - Live charger busy state is derived from active `PAID` bookings covering `now` (removing the broken `cycle_chargers` status-flipping logic).
- **Razorpay verification & webhook fallback:**
  - Creating a Razorpay order converts `booking.amount` with `int((booking.amount * 100).to_integral_value())` and reuses an existing `razorpay_order_id` if already created; already-`PAID` bookings cannot be re-paid.
  - Both client confirmation (`POST /api/bookings/<id>/confirm-payment/`) and server-to-server webhook (`POST /api/webhooks/razorpay/`, verified with `X-Razorpay-Signature` and `RAZORPAY_WEBHOOK_SECRET` when configured) call one idempotent `finalize_booking_payment(...)` inside `transaction.atomic()` locking `Charger` and `Booking` (`select_for_update()`). Client confirmation checks `booking.driver == request.user`, CSRF, `razorpay_order_id == booking.razorpay_order_id`, and `razorpay_client.utility.verify_payment_signature(...)` (dummy mode allowed only when `DEBUG=True` and Razorpay keys are empty).
  - **Expired-hold capture race:** If payment arrives after `expires_at` and another active booking now overlaps that slot, `finalize_booking_payment` sets `booking.status = 'cancelled'`, `booking.refund_status = 'requested'`, saves `razorpay_payment_id`, and returns `409 Conflict` so the admin can refund it instead of double-booking or losing payment.
- **Cancellation & Manual Refunds (Call):** Drivers can cancel a `PAID` booking only when `now <= booking.start - timedelta(hours=1)` (cancellations within 1 hour of `start` or after `start` return `400`). Eligible cancellations set `status = 'cancelled'` and `refund_status = 'requested'` (100% refund model, excluded from host earnings), and the admin processes the refund manually in Razorpay Dashboard and marks `refund_status = 'refunded'` in Django Admin.

### Wallet & Manual Withdrawals
- **No mutable balance column (drift-free ledger):**
  - `pending_balance`: sum of `host_earning` for `Booking` rows on the host's chargers with `status=PAID` and `end > now`.
  - `total_earned`: sum of `host_earning` for `Booking` rows with `status in [PAID, COMPLETED]` and `end <= now`.
  - `reserved_or_paid_out`: sum of `WithdrawalRequest.amount` for the host with `status in [pending, paid]`.
  - `withdrawable_balance = total_earned - reserved_or_paid_out`.
- **Withdrawal requests:** New `WithdrawalRequest` model (`host`, `amount`, `payout_method`, `payout_destination`, `status` in `pending`/`paid`/`rejected`, `admin_note`, `created_at`, `processed_at`). Creating a request locks the host's `User` row (`select_for_update()`), validates `amount >= Decimal("100.00")` and `amount <= withdrawable_balance`, and saves `status='pending'`. Admin marks requests `paid` or `rejected` in Django Admin.

### Unified Charger Map Data
- `GET /api/chargers/` accepts optional `lat`, `lng`, `distance_km` (default `25`, clamped `1..100`) and returns:
  - `private`: approved, active `Charger` objects (`id`, `title`, `description`, `address`, `lat`, `lng`, `plug_type`, `price_per_hour`, `rating`, `photo_url`, `is_busy_now`).
  - `public`: Open Charge Map POIs (`maxresults=100`, using `lat`/`lng`/`distance` when provided or `countrycode=IN` fallback when omitted) with an 8-second upstream timeout, Django cache (5-minute TTL keyed by `lat`/`lng` rounded to `0.1` degree), and graceful fallback (`public: []`, `public_error: true`) when Open Charge Map fails.
  - Each public POI includes `pricing_type` (`"free"`, `"paid"`, or `"unknown"`): `"free"` when `UsageType.IsPayAtLocation is False` and `IsMembershipRequired is False` or `UsageCost` indicates zero/free; `"paid"` when `UsageCost` is non-empty or `IsPayAtLocation is True`; otherwise `"unknown"`. Frontend filter pills support `All`, `Private (Bookable)`, `Public Free`, and `Public Paid`.

---

## 4. What Is Left to the Builder

- Exact Tailwind/React page visual styling and layout polish (within the existing Vite + Tailwind + Leaflet setup).
- Exact Django REST Framework serializer/viewset file split inside `accounts/`, `chargers/`, and `bookings/`.
- Production host choice specifics (`Procfile` / `render.yaml` / `Dockerfile` — provide standard `Procfile` + `runtime.txt` + `build` script compatible with Render/Railway).
