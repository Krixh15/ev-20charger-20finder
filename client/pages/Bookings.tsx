import { useCallback, useEffect, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import {
  AlertCircle,
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  Clock,
  CreditCard,
  Loader2,
  MapPin,
  RefreshCw,
} from "lucide-react";
import type { BookingItem, BookingStatus, RazorpayOrderResponse, RefundStatus } from "@shared/api";
import { useAuth } from "@/hooks/use-auth";
import { ApiError, apiFetch } from "@/lib/api";
import {
  canCancelBooking,
  formatBookingWindow,
  formatHoldRemaining,
  formatInr,
  isHoldExpired,
  openRazorpayCheckout,
  PLUG_LABELS,
} from "@/lib/booking";
import { cn } from "@/lib/utils";

const STATUS_META: Record<BookingStatus, { label: string; className: string }> = {
  created: {
    label: "Payment pending",
    className: "bg-amber-500/[0.12] text-amber-800 dark:text-amber-200",
  },
  paid: {
    label: "Confirmed",
    className: "bg-emerald-500/[0.12] text-emerald-700 dark:text-emerald-300",
  },
  cancelled: {
    label: "Cancelled",
    className: "bg-secondary text-muted-foreground",
  },
  completed: {
    label: "Completed",
    className: "bg-[#0071e3]/[0.12] text-[#0071e3] dark:bg-[#0a84ff]/20 dark:text-[#60a5fa]",
  },
};

const REFUND_LABELS: Record<RefundStatus, string> = {
  none: "",
  requested: "Refund requested",
  refunded: "Refunded",
};

export default function Bookings() {
  const { user, isLoading: authLoading } = useAuth();
  const [bookings, setBookings] = useState<BookingItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const [busyBookingId, setBusyBookingId] = useState<number | null>(null);
  const [confirmCancelId, setConfirmCancelId] = useState<number | null>(null);
  const [dummyOrder, setDummyOrder] = useState<{
    bookingId: number;
    order: RazorpayOrderResponse;
  } | null>(null);

  const [nowMs, setNowMs] = useState(() => Date.now());

  const loadBookings = useCallback(async () => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const data = await apiFetch<BookingItem[]>("/api/bookings/");
      setBookings(data);
      setNowMs(Date.now());
    } catch (err) {
      setErrorMessage(
        err instanceof ApiError ? err.message : "Could not load your bookings right now.",
      );
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authLoading || !user) return;
    void loadBookings();
  }, [authLoading, user, loadBookings]);

  const hasActiveHold = bookings.some((b) => b.status === "created" && !isHoldExpired(b, nowMs));
  const hasCancellable = bookings.some((b) => b.status === "paid" && canCancelBooking(b, nowMs));

  useEffect(() => {
    if (!hasActiveHold && !hasCancellable) return;
    const intervalMs = hasActiveHold ? 1000 : 15_000;
    const timer = window.setInterval(() => setNowMs(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [hasActiveHold, hasCancellable]);

  const replaceBooking = (updated: BookingItem) => {
    setBookings((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
  };

  const confirmPayment = async (
    bookingId: number,
    payload: {
      razorpay_payment_id: string;
      razorpay_order_id: string;
      razorpay_signature: string;
    },
  ) => {
    setBusyBookingId(bookingId);
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await apiFetch<{ booking: BookingItem }>(
        `/api/bookings/${bookingId}/confirm-payment/`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
      replaceBooking(res.booking);
      setDummyOrder(null);
      setActionSuccess(`Payment confirmed for ${res.booking.charger_title}.`);
    } catch (err) {
      setActionError(
        err instanceof ApiError ? err.message : "Could not confirm payment. Please refresh.",
      );
    } finally {
      setBusyBookingId(null);
    }
  };

  const handleCompletePayment = async (booking: BookingItem) => {
    setBusyBookingId(booking.id);
    setActionError(null);
    setActionSuccess(null);
    try {
      const order = await apiFetch<RazorpayOrderResponse>(
        `/api/bookings/${booking.id}/create-order/`,
        { method: "POST" },
      );

      if (order.dummy_mode) {
        setDummyOrder({ bookingId: booking.id, order });
        setBusyBookingId(null);
        return;
      }

      const opened = openRazorpayCheckout({
        order,
        chargerTitle: booking.charger_title,
        user,
        onSuccess: (response) => {
          void confirmPayment(booking.id, response);
        },
        onDismiss: () => {
          setBusyBookingId(null);
          setActionError("Checkout closed before completion. You can retry before the hold expires.");
        },
        onFailure: (message) => {
          setBusyBookingId(null);
          setActionError(message);
        },
      });
      if (!opened) {
        setBusyBookingId(null);
      }
    } catch (err) {
      setActionError(
        err instanceof ApiError ? err.message : "Unable to initiate payment right now.",
      );
      setBusyBookingId(null);
    }
  };

  const handleCancelBooking = async (booking: BookingItem) => {
    setBusyBookingId(booking.id);
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await apiFetch<{ booking: BookingItem }>(`/api/bookings/${booking.id}/cancel/`, {
        method: "POST",
      });
      replaceBooking(res.booking);
      setConfirmCancelId(null);
      setActionSuccess(`Cancelled ${res.booking.charger_title}. A refund has been requested.`);
    } catch (err) {
      setActionError(
        err instanceof ApiError ? err.message : "Could not cancel this booking.",
      );
    } finally {
      setBusyBookingId(null);
    }
  };

  if (!authLoading && !user) {
    return <Navigate to="/login" state={{ from: "/bookings" }} replace />;
  }

  const confirmedCount = bookings.filter((b) => b.status === "paid").length;
  const pendingCount = bookings.filter((b) => b.status === "created" && !isHoldExpired(b, nowMs)).length;

  return (
    <main className="mx-auto w-full max-w-4xl px-4 pb-20 pt-10 sm:px-6 sm:pt-12">
      <div className="flex animate-fade-up flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <h1 className="text-3xl font-semibold tracking-display text-foreground sm:text-4xl">
            My Bookings
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Track upcoming sessions, finish pending payments, or manage cancellations.
          </p>
        </div>

        <div className="flex items-center gap-3">
          {!isLoading && bookings.length > 0 && (
            <div className="hidden items-center gap-2 text-xs font-medium text-muted-foreground sm:flex">
              <span className="rounded-full bg-secondary px-3 py-1 tabular-nums text-foreground">
                {confirmedCount} confirmed
              </span>
              {pendingCount > 0 && (
                <span className="rounded-full bg-amber-500/[0.12] px-3 py-1 tabular-nums text-amber-800 dark:text-amber-200">
                  {pendingCount} pending
                </span>
              )}
            </div>
          )}
          <button
            type="button"
            onClick={() => void loadBookings()}
            disabled={isLoading}
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-black/[0.08] bg-card px-3.5 text-xs font-medium text-foreground shadow-sm transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 dark:border-white/[0.12]"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", isLoading && "animate-spin")} aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      {actionSuccess && (
        <div
          role="status"
          className="mt-6 flex animate-fade-up items-start gap-2.5 rounded-2xl border border-emerald-500/25 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-200"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{actionSuccess}</span>
        </div>
      )}

      {(actionError || errorMessage) && (
        <div
          role="alert"
          className="mt-6 flex animate-fade-up items-start gap-2.5 rounded-2xl border border-destructive/25 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{actionError ?? errorMessage}</span>
        </div>
      )}

      <div className="mt-8 space-y-4">
        {authLoading || isLoading ? (
          [0, 1, 2].map((i) => (
            <div
              key={i}
              aria-hidden="true"
              className="h-36 animate-pulse rounded-3xl surface-hairline bg-card"
            />
          ))
        ) : bookings.length === 0 ? (
          <div className="animate-fade-up rounded-3xl surface-hairline bg-card p-12 text-center shadow-apple-sm">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-secondary text-muted-foreground">
              <CalendarClock className="h-7 w-7" strokeWidth={1.7} aria-hidden="true" />
            </div>
            <h2 className="mt-5 text-xl font-semibold tracking-display text-foreground">
              No bookings yet
            </h2>
            <p className="mx-auto mt-2 max-w-sm text-sm text-muted-foreground">
              Find a verified private charger near you and reserve an hourly slot in seconds.
            </p>
            <Link
              to="/"
              className="mt-6 inline-flex h-10 items-center gap-1.5 rounded-full bg-primary px-6 text-sm font-medium text-primary-foreground shadow-sm transition-all ease-apple hover:brightness-105"
            >
              Explore chargers
              <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </div>
        ) : (
          bookings.map((booking, index) => {
            const statusMeta = STATUS_META[booking.status];
            const expired = isHoldExpired(booking, nowMs);
            const holdLabel =
              booking.status === "created" ? formatHoldRemaining(booking.expires_at, nowMs) : null;
            const cancellable = canCancelBooking(booking, nowMs);
            const isBusy = busyBookingId === booking.id;
            const showDummyCard =
              booking.status === "created" && dummyOrder?.bookingId === booking.id && !expired;
            const showCancelConfirm = confirmCancelId === booking.id && cancellable;

            return (
              <article
                key={booking.id}
                style={{ animationDelay: `${Math.min(index * 45, 240)}ms` }}
                className="animate-fade-up rounded-3xl surface-hairline bg-card p-6 shadow-apple-sm transition-all duration-300 ease-apple hover:shadow-apple"
              >
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={cn(
                          "inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold",
                          expired && booking.status === "created"
                            ? "bg-secondary text-muted-foreground"
                            : statusMeta.className,
                        )}
                      >
                        {expired && booking.status === "created"
                          ? "Hold expired"
                          : statusMeta.label}
                      </span>
                      <span className="rounded-full bg-secondary px-2.5 py-0.5 text-[11px] font-medium text-foreground">
                        {PLUG_LABELS[booking.charger_plug_type]}
                      </span>
                      {booking.refund_status !== "none" && (
                        <span
                          className={cn(
                            "rounded-full px-2.5 py-0.5 text-[11px] font-semibold",
                            booking.refund_status === "refunded"
                              ? "bg-emerald-500/[0.12] text-emerald-700 dark:text-emerald-300"
                              : "bg-amber-500/[0.12] text-amber-800 dark:text-amber-200",
                          )}
                        >
                          {REFUND_LABELS[booking.refund_status]}
                        </span>
                      )}
                      {holdLabel && !expired && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-amber-800 dark:text-amber-200">
                          <Clock className="h-3 w-3" aria-hidden="true" />
                          {holdLabel}
                        </span>
                      )}
                    </div>

                    <Link
                      to={`/chargers/${booking.charger_id}`}
                      className="block truncate text-lg font-semibold tracking-tight text-foreground transition-colors hover:text-primary"
                    >
                      {booking.charger_title}
                    </Link>

                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate">{booking.charger_address}</span>
                    </p>

                    <p className="flex items-center gap-1.5 text-sm font-medium tabular-nums text-foreground">
                      <CalendarClock
                        className="h-4 w-4 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                      <span>{formatBookingWindow(booking.start, booking.end)}</span>
                    </p>
                  </div>

                  <div className="flex shrink-0 flex-row items-center justify-between gap-4 sm:flex-col sm:items-end">
                    <div className="sm:text-right">
                      <p className="text-xl font-semibold tabular-nums tracking-tight text-foreground">
                        {formatInr(booking.amount)}
                      </p>
                      <p className="text-[11px] tabular-nums text-muted-foreground">
                        Booking #{booking.id}
                      </p>
                    </div>

                    {booking.status === "created" && !expired && !showDummyCard && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleCompletePayment(booking)}
                        className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-medium text-primary-foreground shadow-sm transition-all ease-apple hover:brightness-105 active:scale-[0.98] disabled:opacity-60"
                      >
                        {isBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        Complete Payment
                      </button>
                    )}

                    {cancellable && !showCancelConfirm && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setConfirmCancelId(booking.id);
                          setActionError(null);
                        }}
                        className="inline-flex h-9 items-center rounded-full border border-destructive/25 bg-destructive/5 px-4 text-xs font-medium text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-60"
                      >
                        Cancel Booking
                      </button>
                    )}
                  </div>
                </div>

                {showDummyCard && dummyOrder && (
                  <div className="mt-4 flex flex-col gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/[0.08] p-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="space-y-0.5 text-xs">
                      <p className="font-semibold text-foreground">Dev Dummy Payment Mode</p>
                      <p className="font-mono text-[11px] text-muted-foreground">
                        Order: {dummyOrder.order.order_id}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          void confirmPayment(booking.id, {
                            razorpay_payment_id: `pay_dummy_${Date.now()}`,
                            razorpay_order_id: dummyOrder.order.order_id,
                            razorpay_signature: "",
                          })
                        }
                        className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#10b981] px-4 text-xs font-medium text-white shadow-sm transition-all hover:brightness-105 disabled:opacity-60"
                      >
                        {isBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        Confirm Dummy Payment
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => setDummyOrder(null)}
                        className="inline-flex h-9 items-center rounded-full border border-black/[0.08] bg-background px-3.5 text-xs font-medium text-foreground hover:bg-secondary dark:border-white/[0.12]"
                      >
                        Close
                      </button>
                    </div>
                  </div>
                )}

                {showCancelConfirm && (
                  <div className="mt-4 flex flex-col gap-3 rounded-2xl border border-destructive/25 bg-destructive/5 p-4 sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-xs font-medium text-foreground">
                      Cancel this booking and request a refund of{" "}
                      <span className="tabular-nums font-semibold">
                        {formatInr(booking.amount)}
                      </span>
                      ?
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleCancelBooking(booking)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-full bg-destructive px-4 text-xs font-medium text-destructive-foreground transition-all hover:brightness-105 disabled:opacity-60"
                      >
                        {isBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        Confirm cancel
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => setConfirmCancelId(null)}
                        className="inline-flex h-8 items-center rounded-full border border-black/[0.08] bg-background px-3.5 text-xs font-medium text-foreground hover:bg-secondary dark:border-white/[0.12]"
                      >
                        Keep booking
                      </button>
                    </div>
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>
    </main>
  );
}
