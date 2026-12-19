import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  AlertCircle,
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  Clock,
  CreditCard,
  Loader2,
  MapPin,
  PlugZap,
  ShieldCheck,
  Star,
  Zap,
} from "lucide-react";
import type {
  BookingItem,
  ChargerSlot,
  ChargerSlotsResponse,
  PrivateCharger,
  RazorpayOrderResponse,
} from "@shared/api";
import { useAuth } from "@/hooks/use-auth";
import { ApiError, apiFetch } from "@/lib/api";
import {
  dateAndTimeToIso,
  estimateBookingTotal,
  formatBookingWindow,
  formatHoldRemaining,
  formatInr,
  formatLocalDate,
  formatSlotTime,
  getDefaultSlotTimes,
  isHoldExpired,
  isSafeImageUrl,
  openRazorpayCheckout,
  PLUG_LABELS,
} from "@/lib/booking";
import { cn } from "@/lib/utils";

const QUICK_DURATIONS = [
  { label: "30m", minutes: 30 },
  { label: "1 hr", minutes: 60 },
  { label: "2 hr", minutes: 120 },
  { label: "3 hr", minutes: 180 },
];

function addMinutesToTime(timeStr: string, minutes: number): string | null {
  const match = /^(\d{2}):(\d{2})$/.exec(timeStr);
  if (!match) return null;
  const total = Number(match[1]) * 60 + Number(match[2]) + minutes;
  if (total >= 24 * 60) return null;
  const hh = String(Math.floor(total / 60)).padStart(2, "0");
  const mm = String(total % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

function ChargerHeroMedia({ charger }: { charger: PrivateCharger }) {
  const [failed, setFailed] = useState(false);
  const safeSrc = isSafeImageUrl(charger.photo_url) ? charger.photo_url.trim() : "";

  if (safeSrc && !failed) {
    return (
      <img
        src={safeSrc}
        alt={charger.title}
        onError={() => setFailed(true)}
        className="h-64 w-full object-cover sm:h-72"
      />
    );
  }

  return (
    <div className="flex h-64 w-full items-center justify-center bg-gradient-to-br from-emerald-500/15 via-secondary to-primary/[0.12] text-emerald-600 dark:text-emerald-400 sm:h-72">
      <div className="flex h-20 w-20 items-center justify-center rounded-3xl bg-background/85 shadow-apple-sm backdrop-blur-sm">
        <PlugZap className="h-10 w-10" strokeWidth={1.6} aria-hidden="true" />
      </div>
    </div>
  );
}

export default function ChargerDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user, isLoading: authLoading } = useAuth();

  const chargerId = id && /^\d+$/.test(id) ? Number(id) : null;
  const today = useMemo(() => formatLocalDate(), []);
  const initialTimes = useMemo(() => getDefaultSlotTimes(today), [today]);

  const [charger, setCharger] = useState<PrivateCharger | null>(null);
  const [loadingCharger, setLoadingCharger] = useState(true);
  const [chargerError, setChargerError] = useState<string | null>(null);

  const [selectedDate, setSelectedDate] = useState(today);
  const [startTime, setStartTime] = useState(initialTimes.startTime);
  const [endTime, setEndTime] = useState(initialTimes.endTime);

  const [busySlots, setBusySlots] = useState<ChargerSlot[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [slotsError, setSlotsError] = useState<string | null>(null);

  const [pendingBooking, setPendingBooking] = useState<BookingItem | null>(null);
  const [pendingOrder, setPendingOrder] = useState<RazorpayOrderResponse | null>(null);
  const [confirmedBooking, setConfirmedBooking] = useState<BookingItem | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const loadSlots = useCallback(async (targetId: number, dateStr: string) => {
    setLoadingSlots(true);
    setSlotsError(null);
    try {
      const data = await apiFetch<ChargerSlotsResponse>(
        `/api/chargers/${targetId}/slots/?date=${encodeURIComponent(dateStr)}`,
      );
      setBusySlots(data.busy_slots);
    } catch (err) {
      setSlotsError(
        err instanceof ApiError ? err.message : "Could not load busy slots for this date.",
      );
    } finally {
      setLoadingSlots(false);
    }
  }, []);

  useEffect(() => {
    if (!chargerId) {
      setLoadingCharger(false);
      setChargerError("Invalid charger ID.");
      return;
    }

    let cancelled = false;
    setLoadingCharger(true);
    setChargerError(null);

    (async () => {
      try {
        const data = await apiFetch<PrivateCharger>(`/api/chargers/${chargerId}/`);
        if (!cancelled) setCharger(data);
      } catch (err) {
        if (!cancelled) {
          setChargerError(
            err instanceof ApiError && err.status === 404
              ? "This charger is unavailable or could not be found."
              : err instanceof ApiError
                ? err.message
                : "Could not load charger details.",
          );
        }
      } finally {
        if (!cancelled) setLoadingCharger(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [chargerId]);

  useEffect(() => {
    if (!chargerId) return;
    void loadSlots(chargerId, selectedDate);
  }, [chargerId, selectedDate, loadSlots]);

  useEffect(() => {
    if (!pendingBooking || confirmedBooking) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [pendingBooking, confirmedBooking]);

  const startIso = dateAndTimeToIso(selectedDate, startTime);
  const endIso = dateAndTimeToIso(selectedDate, endTime);
  const pricePerHour = charger ? Number(charger.price_per_hour) : 0;
  const estimate =
    startIso && endIso ? estimateBookingTotal(startIso, endIso, pricePerHour) : null;

  const isStartInPast = startIso ? Date.parse(startIso) <= Date.now() : false;

  const hasLocalOverlap = useMemo(() => {
    if (!startIso || !endIso) return false;
    const s = Date.parse(startIso);
    const e = Date.parse(endIso);
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return false;
    return busySlots.some((slot) => {
      const bs = Date.parse(slot.start);
      const be = Date.parse(slot.end);
      return Number.isFinite(bs) && Number.isFinite(be) && bs < e && be > s;
    });
  }, [busySlots, startIso, endIso]);

  const validationHint = useMemo(() => {
    if (!startIso || !endIso) return "Choose a valid date, start time, and end time.";
    const diffSec = (Date.parse(endIso) - Date.parse(startIso)) / 1000;
    if (diffSec <= 0) return "End time must be after start time.";
    if (diffSec < 1800) return "Minimum booking duration is 30 minutes.";
    if (diffSec > 86400) return "Maximum booking duration is 24 hours.";
    if (isStartInPast) return "Start time must be in the future.";
    return null;
  }, [startIso, endIso, isStartInPast]);

  const holdExpired = pendingBooking ? isHoldExpired(pendingBooking, nowMs) : false;
  const holdRemaining = pendingBooking
    ? formatHoldRemaining(pendingBooking.expires_at, nowMs)
    : null;

  const handleDateChange = (nextDate: string) => {
    setSelectedDate(nextDate);
    setActionError(null);
    const defaults = getDefaultSlotTimes(nextDate);
    setStartTime(defaults.startTime);
    setEndTime(defaults.endTime);
  };

  const confirmPayment = useCallback(
    async (
      bookingId: number,
      payload: {
        razorpay_payment_id: string;
        razorpay_order_id: string;
        razorpay_signature: string;
      },
    ) => {
      setSubmitting(true);
      setActionError(null);
      try {
        const res = await apiFetch<{ booking: BookingItem }>(
          `/api/bookings/${bookingId}/confirm-payment/`,
          {
            method: "POST",
            body: JSON.stringify(payload),
          },
        );
        setConfirmedBooking(res.booking);
        setPendingBooking(null);
        setPendingOrder(null);
        if (chargerId) {
          void loadSlots(chargerId, selectedDate);
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          setPendingBooking(null);
          setPendingOrder(null);
          if (chargerId) {
            void loadSlots(chargerId, selectedDate);
          }
        }
        setActionError(
          err instanceof ApiError
            ? err.message
            : "Payment confirmation failed. Check My Bookings before retrying.",
        );
      } finally {
        setSubmitting(false);
      }
    },
    [chargerId, loadSlots, selectedDate],
  );

  const launchOrderCheckout = useCallback(
    (booking: BookingItem, order: RazorpayOrderResponse) => {
      if (order.dummy_mode) {
        setPendingBooking(booking);
        setPendingOrder(order);
        setSubmitting(false);
        return;
      }

      setPendingBooking(booking);
      setPendingOrder(order);
      const opened = openRazorpayCheckout({
        order,
        chargerTitle: charger?.title ?? booking.charger_title,
        user,
        onSuccess: (response) => {
          void confirmPayment(booking.id, response);
        },
        onDismiss: () => {
          setSubmitting(false);
          setActionError(
            "Checkout closed. Your slot is still held — click Pay Now to complete payment.",
          );
        },
        onFailure: (message) => {
          setSubmitting(false);
          setActionError(message);
        },
      });

      if (!opened) {
        setSubmitting(false);
      }
    },
    [charger?.title, confirmPayment, user],
  );

  const handleBookAndPay = async () => {
    if (!charger) return;
    if (!user) {
      navigate("/login", { state: { from: `/chargers/${charger.id}` } });
      return;
    }

    setActionError(null);
    setSubmitting(true);

    try {
      let booking = pendingBooking;
      if (!booking || isHoldExpired(booking, Date.now())) {
        if (!startIso || !endIso || !estimate || validationHint) {
          setSubmitting(false);
          setActionError(validationHint ?? "Choose a valid booking window.");
          return;
        }
        const created = await apiFetch<{ booking: BookingItem }>("/api/bookings/", {
          method: "POST",
          body: JSON.stringify({
            charger_id: charger.id,
            start: startIso,
            end: endIso,
          }),
        });
        booking = created.booking;
        setPendingBooking(booking);
        setNowMs(Date.now());
      }

      const order = await apiFetch<RazorpayOrderResponse>(
        `/api/bookings/${booking.id}/create-order/`,
        { method: "POST" },
      );
      launchOrderCheckout(booking, order);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        navigate("/login", { state: { from: `/chargers/${charger.id}` } });
        return;
      }
      setActionError(
        err instanceof ApiError
          ? err.message
          : "Could not start your booking right now. Please try again.",
      );
      setSubmitting(false);
    }
  };

  const handleResetHold = () => {
    setPendingBooking(null);
    setPendingOrder(null);
    setActionError(null);
    if (chargerId) {
      void loadSlots(chargerId, selectedDate);
    }
  };

  if (loadingCharger) {
    return (
      <main className="mx-auto w-full max-w-6xl px-4 py-12 sm:px-6">
        <div className="h-6 w-32 animate-pulse rounded-full bg-secondary" />
        <div className="mt-6 grid gap-8 lg:grid-cols-12">
          <div className="h-[460px] animate-pulse rounded-3xl surface-hairline bg-card lg:col-span-5" />
          <div className="h-[460px] animate-pulse rounded-3xl surface-hairline bg-card lg:col-span-7" />
        </div>
      </main>
    );
  }

  if (chargerError || !charger) {
    return (
      <main className="mx-auto flex min-h-[calc(100vh-3.5rem)] w-full max-w-lg items-center justify-center px-4 py-16">
        <div className="w-full animate-fade-up rounded-3xl surface-hairline bg-card p-10 text-center shadow-apple">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-destructive/10 text-destructive">
            <AlertCircle className="h-6 w-6" aria-hidden="true" />
          </div>
          <h1 className="mt-4 text-2xl font-semibold tracking-display text-foreground">
            Charger unavailable
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {chargerError ?? "This station is no longer listed."}
          </p>
          <Link
            to="/"
            className="mt-6 inline-flex h-10 items-center gap-2 rounded-full bg-primary px-5 text-sm font-medium text-primary-foreground transition-all hover:brightness-105"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Back to explorer
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto w-full max-w-6xl px-4 pb-20 pt-8 sm:px-6 sm:pt-10">
      <Link
        to="/"
        className="inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Back to map
      </Link>

      <div className="mt-6 grid gap-8 lg:grid-cols-12">
        {/* Left column: Charger summary */}
        <article className="animate-fade-up overflow-hidden rounded-3xl surface-hairline bg-card shadow-apple lg:col-span-5 lg:self-start">
          <div className="relative overflow-hidden">
            <ChargerHeroMedia charger={charger} />
            <span
              className={cn(
                "absolute left-4 top-4 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium shadow-sm backdrop-blur-md",
                charger.is_busy_now
                  ? "bg-amber-500/90 text-white"
                  : "bg-background/90 text-emerald-700 dark:text-emerald-300",
              )}
            >
              <span
                className={cn(
                  "h-1.5 w-1.5 rounded-full",
                  charger.is_busy_now ? "bg-white" : "bg-[#10b981]",
                )}
              />
              {charger.is_busy_now ? "In use right now" : "Available now"}
            </span>
          </div>

          <div className="p-6 sm:p-7">
            <div className="flex flex-wrap items-center gap-2 text-xs font-medium">
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/[0.12] px-2.5 py-1 text-emerald-700 dark:text-emerald-300">
                <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                Private Bookable
              </span>
              <span className="rounded-full bg-secondary px-2.5 py-1 text-foreground">
                {PLUG_LABELS[charger.plug_type]}
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-secondary px-2.5 py-1 tabular-nums text-foreground">
                <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" aria-hidden="true" />
                {charger.rating > 0 ? charger.rating.toFixed(1) : "New"}
              </span>
            </div>

            <h1 className="mt-4 text-2xl font-semibold tracking-display text-foreground sm:text-[28px]">
              {charger.title}
            </h1>
            <p className="mt-2 flex items-start gap-1.5 text-sm text-muted-foreground">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{charger.address}</span>
            </p>

            {charger.description && (
              <p className="mt-4 text-sm leading-relaxed text-muted-foreground">
                {charger.description}
              </p>
            )}

            <div className="mt-6 flex items-baseline justify-between rounded-2xl bg-secondary/75 px-5 py-4">
              <span className="text-sm font-medium text-muted-foreground">Hourly rate</span>
              <div className="text-right">
                <span className="text-2xl font-semibold tabular-nums tracking-tight text-foreground">
                  {formatInr(charger.price_per_hour)}
                </span>
                <span className="ml-1 text-sm text-muted-foreground">/ hr</span>
              </div>
            </div>

            <div className="mt-5 flex items-start gap-2.5 text-xs text-muted-foreground">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
              <p>
                Free cancellation up to 1 hour before your session starts. Slots are held for 15
                minutes while you complete checkout.
              </p>
            </div>
          </div>
        </article>

        {/* Right column: Live slot picker & checkout */}
        <section
          aria-label="Book charging slot"
          className="animate-fade-up rounded-3xl surface-hairline bg-card p-6 shadow-apple sm:p-8 lg:col-span-7"
          style={{ animationDelay: "70ms" }}
        >
          {confirmedBooking ? (
            <div className="flex animate-scale-in flex-col items-center py-8 text-center">
              <div className="flex h-16 w-16 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 className="h-9 w-9" strokeWidth={1.8} aria-hidden="true" />
              </div>
              <h2 className="mt-5 text-2xl font-semibold tracking-display text-foreground">
                Booking confirmed
              </h2>
              <p className="mt-2 max-w-md text-sm text-muted-foreground">
                Your session at <span className="font-medium text-foreground">{charger.title}</span>{" "}
                is paid and reserved.
              </p>

              <dl className="mt-7 w-full max-w-md space-y-3 rounded-2xl bg-secondary/70 p-5 text-left text-sm">
                <div className="flex items-center justify-between gap-4">
                  <dt className="text-muted-foreground">Time window</dt>
                  <dd className="text-right font-medium tabular-nums text-foreground">
                    {formatBookingWindow(confirmedBooking.start, confirmedBooking.end)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <dt className="text-muted-foreground">Amount paid</dt>
                  <dd className="font-semibold tabular-nums text-foreground">
                    {formatInr(confirmedBooking.amount)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <dt className="text-muted-foreground">Payment ID</dt>
                  <dd className="truncate font-mono text-xs text-muted-foreground">
                    {confirmedBooking.razorpay_payment_id}
                  </dd>
                </div>
              </dl>

              <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
                <Link
                  to="/bookings"
                  className="inline-flex h-11 items-center rounded-full bg-primary px-6 text-sm font-medium text-primary-foreground shadow-sm transition-all ease-apple hover:brightness-105"
                >
                  View My Bookings
                </Link>
                <Link
                  to="/"
                  className="inline-flex h-11 items-center rounded-full border border-black/[0.08] bg-background px-6 text-sm font-medium text-foreground transition-colors hover:bg-secondary dark:border-white/[0.12]"
                >
                  Explore more chargers
                </Link>
              </div>
            </div>
          ) : (
            <div className="space-y-6">
              <div>
                <h2 className="text-xl font-semibold tracking-display text-foreground sm:text-2xl">
                  Reserve a slot
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Choose a date and time window. Busy intervals update live.
                </p>
              </div>

              {actionError && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-2xl border border-destructive/25 bg-destructive/10 px-4 py-3 text-sm text-destructive"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{actionError}</span>
                </div>
              )}

              {/* Dummy payment confirmation mode */}
              {pendingBooking && pendingOrder?.dummy_mode && !holdExpired ? (
                <div className="animate-scale-in space-y-5 rounded-3xl border border-amber-500/30 bg-amber-500/[0.07] p-6">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/20 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-200">
                        <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
                        Dev Dummy Payment Mode
                      </span>
                      <h3 className="mt-2.5 text-lg font-semibold text-foreground">
                        Complete simulated checkout
                      </h3>
                      <p className="mt-1 text-xs text-muted-foreground">
                        Razorpay keys are unset in local dev mode. Confirm below to mark booking #
                        {pendingBooking.id} paid.
                      </p>
                    </div>
                    {holdRemaining && (
                      <span className="shrink-0 rounded-full bg-background/80 px-2.5 py-1 text-xs font-medium tabular-nums text-foreground shadow-sm">
                        {holdRemaining}
                      </span>
                    )}
                  </div>

                  <dl className="space-y-2 rounded-2xl bg-background/80 p-4 text-sm">
                    <div className="flex items-center justify-between gap-4">
                      <dt className="text-muted-foreground">Slot</dt>
                      <dd className="text-right font-medium tabular-nums text-foreground">
                        {formatBookingWindow(pendingBooking.start, pendingBooking.end)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-4">
                      <dt className="text-muted-foreground">Order ID</dt>
                      <dd className="truncate font-mono text-xs text-muted-foreground">
                        {pendingOrder.order_id}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-4 border-t border-border pt-2">
                      <dt className="font-medium text-foreground">Total due</dt>
                      <dd className="text-lg font-semibold tabular-nums text-foreground">
                        {formatInr(pendingBooking.amount)}
                      </dd>
                    </div>
                  </dl>

                  <div className="flex flex-col gap-2.5 sm:flex-row">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() =>
                        void confirmPayment(pendingBooking.id, {
                          razorpay_payment_id: `pay_dummy_${Date.now()}`,
                          razorpay_order_id: pendingOrder.order_id,
                          razorpay_signature: "",
                        })
                      }
                      className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-full bg-[#10b981] px-5 text-sm font-medium text-white shadow-sm transition-all ease-apple hover:brightness-105 active:scale-[0.99] disabled:opacity-60"
                    >
                      {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                      {submitting ? "Confirming..." : "Complete Dummy Payment"}
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={handleResetHold}
                      className="inline-flex h-11 items-center justify-center rounded-full border border-black/[0.08] bg-background px-5 text-sm font-medium text-foreground transition-colors hover:bg-secondary dark:border-white/[0.12]"
                    >
                      Change slot
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {/* Date picker */}
                  <div className="space-y-2">
                    <label
                      htmlFor="booking-date"
                      className="flex items-center gap-1.5 text-sm font-medium text-foreground"
                    >
                      <CalendarClock className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                      Date
                    </label>
                    <input
                      id="booking-date"
                      type="date"
                      min={today}
                      value={selectedDate}
                      disabled={Boolean(pendingBooking && !holdExpired)}
                      onChange={(e) => handleDateChange(e.target.value)}
                      className="h-11 w-full rounded-xl border border-input bg-background px-3.5 text-sm tabular-nums text-foreground transition-all ease-apple focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:opacity-60"
                    />
                  </div>

                  {/* Busy slots display */}
                  <div className="space-y-2.5 rounded-2xl bg-secondary/65 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-foreground">
                        Busy slots on {selectedDate}
                      </span>
                      {loadingSlots && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
                      )}
                    </div>
                    {slotsError ? (
                      <p className="text-xs text-destructive">{slotsError}</p>
                    ) : busySlots.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        {loadingSlots
                          ? "Checking availability..."
                          : "No bookings on this date — all hours are currently open."}
                      </p>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        {busySlots.map((slot, index) => (
                          <span
                            key={`${slot.start}-${slot.end}-${index}`}
                            className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/25 bg-amber-500/10 px-3 py-1 text-xs font-medium tabular-nums text-amber-800 dark:text-amber-200"
                          >
                            <Clock className="h-3 w-3" aria-hidden="true" />
                            {formatSlotTime(slot.start)} – {formatSlotTime(slot.end)}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Time pickers */}
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="booking-start"
                        className="block text-sm font-medium text-foreground"
                      >
                        Start time
                      </label>
                      <input
                        id="booking-start"
                        type="time"
                        value={startTime}
                        disabled={Boolean(pendingBooking && !holdExpired)}
                        onChange={(e) => {
                          setStartTime(e.target.value);
                          setActionError(null);
                        }}
                        className="h-11 w-full rounded-xl border border-input bg-background px-3.5 text-sm tabular-nums text-foreground transition-all ease-apple focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:opacity-60"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label
                        htmlFor="booking-end"
                        className="block text-sm font-medium text-foreground"
                      >
                        End time
                      </label>
                      <input
                        id="booking-end"
                        type="time"
                        value={endTime}
                        disabled={Boolean(pendingBooking && !holdExpired)}
                        onChange={(e) => {
                          setEndTime(e.target.value);
                          setActionError(null);
                        }}
                        className="h-11 w-full rounded-xl border border-input bg-background px-3.5 text-sm tabular-nums text-foreground transition-all ease-apple focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:opacity-60"
                      />
                    </div>
                  </div>

                  {/* Quick duration chips */}
                  {!pendingBooking || holdExpired ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-medium text-muted-foreground">
                        Quick duration:
                      </span>
                      {QUICK_DURATIONS.map((chip) => {
                        const candidateEnd = addMinutesToTime(startTime, chip.minutes);
                        const isActive = candidateEnd === endTime;
                        return (
                          <button
                            key={chip.label}
                            type="button"
                            disabled={!candidateEnd}
                            onClick={() => {
                              if (candidateEnd) {
                                setEndTime(candidateEnd);
                                setActionError(null);
                              }
                            }}
                            className={cn(
                              "h-8 rounded-full px-3 text-xs font-medium tabular-nums transition-all duration-200 ease-apple focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40",
                              isActive
                                ? "bg-foreground text-background shadow-sm"
                                : "bg-secondary text-muted-foreground hover:text-foreground",
                            )}
                          >
                            {chip.label}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  {/* Active hold indicator if Razorpay checkout was dismissed */}
                  {pendingBooking && !holdExpired && (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-primary/25 bg-primary/10 px-4 py-3 text-xs">
                      <span className="font-medium text-foreground">
                        Slot held for you ·{" "}
                        <span className="tabular-nums text-primary">{holdRemaining}</span>
                      </span>
                      <button
                        type="button"
                        onClick={handleResetHold}
                        className="font-medium text-primary hover:underline"
                      >
                        Change slot
                      </button>
                    </div>
                  )}

                  {hasLocalOverlap && (!pendingBooking || holdExpired) && (
                    <div
                      role="status"
                      className="flex items-start gap-2 rounded-2xl border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-200"
                    >
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>
                        This window overlaps a busy slot above. Pick a different start or end time.
                      </span>
                    </div>
                  )}

                  {/* Price summary */}
                  <div className="rounded-2xl border border-black/[0.06] bg-secondary/50 p-5 dark:border-white/[0.08]">
                    {estimate ? (
                      <div className="space-y-2.5 text-sm">
                        <div className="flex items-center justify-between text-muted-foreground">
                          <span>Duration</span>
                          <span className="tabular-nums text-foreground">
                            {estimate.hours} {estimate.hours === 1 ? "hr" : "hrs"}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-muted-foreground">
                          <span>Rate</span>
                          <span className="tabular-nums text-foreground">
                            {formatInr(charger.price_per_hour)}/hr
                          </span>
                        </div>
                        <div className="flex items-baseline justify-between border-t border-black/[0.06] pt-3 dark:border-white/[0.08]">
                          <span className="font-medium text-foreground">Estimated total</span>
                          <span className="text-2xl font-semibold tabular-nums tracking-tight text-foreground">
                            {formatInr(estimate.totalInr)}
                          </span>
                        </div>
                      </div>
                    ) : (
                      <p className="text-sm text-muted-foreground">
                        {validationHint ?? "Select a valid window to see the total estimate."}
                      </p>
                    )}
                    {validationHint && estimate && (
                      <p className="mt-3 text-xs font-medium text-destructive">{validationHint}</p>
                    )}
                  </div>

                  {/* CTA */}
                  <button
                    type="button"
                    disabled={
                      authLoading ||
                      submitting ||
                      (Boolean(user) &&
                        (!pendingBooking || holdExpired) &&
                        (!estimate || Boolean(validationHint) || hasLocalOverlap))
                    }
                    onClick={() => void handleBookAndPay()}
                    className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-primary text-sm font-medium text-primary-foreground shadow-sm transition-all duration-200 ease-apple hover:brightness-105 active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-55"
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                        Preparing checkout...
                      </>
                    ) : !user ? (
                      "Sign in to book"
                    ) : pendingBooking && !holdExpired ? (
                      `Pay Now · ${formatInr(pendingBooking.amount)}`
                    ) : estimate ? (
                      `Book & Pay · ${formatInr(estimate.totalInr)}`
                    ) : (
                      "Book & Pay"
                    )}
                  </button>
                </>
              )}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
