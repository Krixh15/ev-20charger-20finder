import type {
  AuthUser,
  BookingItem,
  PlugType,
  RazorpayOrderResponse,
} from "@shared/api";

export const MIN_BOOKING_SECONDS = 1800; // 30 minutes
export const MAX_BOOKING_SECONDS = 86400; // 24 hours
export const CANCELLATION_CUTOFF_MS = 60 * 60 * 1000; // 1 hour

export type PricingFilter = "all" | "private" | "free" | "paid";
export type PlugFilter = "all" | PlugType;

export const PLUG_LABELS: Record<PlugType, string> = {
  type2: "Type 2",
  ccs: "CCS",
  chademo: "CHAdeMO",
};

export interface BookingEstimate {
  hours: number;
  totalInr: number;
}

export function estimateBookingTotal(
  startIso: string,
  endIso: string,
  pricePerHour: number,
): BookingEstimate | null {
  if (!Number.isFinite(pricePerHour) || pricePerHour <= 0) {
    return null;
  }

  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return null;
  }

  const durationSeconds = (endMs - startMs) / 1000;
  if (durationSeconds < MIN_BOOKING_SECONDS || durationSeconds > MAX_BOOKING_SECONDS) {
    return null;
  }

  const hours = Math.round((durationSeconds / 3600) * 100) / 100;
  const totalInr = Math.round(((durationSeconds * pricePerHour) / 3600) * 100) / 100;
  return { hours, totalInr };
}

export function formatInr(value: number | string): string {
  const num = typeof value === "string" ? Number(value) : value;
  if (!Number.isFinite(num)) return "₹0";
  const hasDecimals = Math.round(num * 100) % 100 !== 0;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(num);
}

export function formatLocalDate(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function formatLocalTime(date: Date): string {
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

export function getDefaultSlotTimes(dateStr: string): { startTime: string; endTime: string } {
  const today = formatLocalDate();
  if (dateStr !== today) {
    return { startTime: "10:00", endTime: "11:00" };
  }

  const start = new Date();
  start.setSeconds(0, 0);
  start.setMinutes(start.getMinutes() + 30);
  const remainder = start.getMinutes() % 30;
  if (remainder !== 0) {
    start.setMinutes(start.getMinutes() + (30 - remainder));
  }
  const end = new Date(start.getTime() + 60 * 60 * 1000);
  if (formatLocalDate(end) !== today) {
    return { startTime: "22:00", endTime: "23:00" };
  }
  return { startTime: formatLocalTime(start), endTime: formatLocalTime(end) };
}

export function dateAndTimeToIso(dateStr: string, timeStr: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || !/^\d{2}:\d{2}$/.test(timeStr)) {
    return null;
  }
  const parsed = new Date(`${dateStr}T${timeStr}:00`);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return parsed.toISOString();
}

export function canCancelBooking(
  booking: Pick<BookingItem, "status" | "start">,
  nowMs = Date.now(),
): boolean {
  if (booking.status !== "paid") return false;
  const startMs = Date.parse(booking.start);
  if (!Number.isFinite(startMs)) return false;
  return startMs - nowMs > CANCELLATION_CUTOFF_MS;
}

export function isHoldExpired(
  booking: Pick<BookingItem, "status" | "expires_at">,
  nowMs = Date.now(),
): boolean {
  if (booking.status !== "created") return false;
  if (!booking.expires_at) return true;
  const expMs = Date.parse(booking.expires_at);
  return !Number.isFinite(expMs) || expMs <= nowMs;
}

export function formatHoldRemaining(
  expiresAt: string | null,
  nowMs = Date.now(),
): string | null {
  if (!expiresAt) return null;
  const expMs = Date.parse(expiresAt);
  if (!Number.isFinite(expMs)) return null;
  const diffSec = Math.floor((expMs - nowMs) / 1000);
  if (diffSec <= 0) return "Expired";
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `${mins}:${String(secs).padStart(2, "0")} left`;
}

export function formatSlotTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString("en-IN", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

export function formatBookingWindow(startIso: string, endIso: string): string {
  const start = new Date(startIso);
  const end = new Date(endIso);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return "Invalid time";
  }
  const sameDay = start.toDateString() === end.toDateString();
  const dateLabel = start.toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  const startTime = formatSlotTime(startIso);
  const endTime = formatSlotTime(endIso);
  if (sameDay) {
    return `${dateLabel} · ${startTime} – ${endTime}`;
  }
  const endDateLabel = end.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
  });
  return `${dateLabel}, ${startTime} – ${endDateLabel}, ${endTime}`;
}

export function buildChargersQuery(params: {
  lat?: number | null;
  lng?: number | null;
  distanceKm?: number;
  plug?: PlugFilter;
  pricing?: PricingFilter;
}): string {
  const search = new URLSearchParams();
  if (
    params.lat != null &&
    params.lng != null &&
    Number.isFinite(params.lat) &&
    Number.isFinite(params.lng)
  ) {
    search.set("lat", String(Number(params.lat.toFixed(4))));
    search.set("lng", String(Number(params.lng.toFixed(4))));
    if (params.distanceKm && Number.isFinite(params.distanceKm)) {
      search.set("distance_km", String(Math.max(1, Math.min(100, Math.round(params.distanceKm)))));
    }
  }
  if (params.plug && params.plug !== "all") {
    search.set("plug", params.plug);
  }
  if (params.pricing && params.pricing !== "all") {
    search.set("pricing", params.pricing);
  }
  const query = search.toString();
  return query ? `?${query}` : "";
}

export function isSafeImageUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function distanceKmForZoom(zoom: number): number {
  if (zoom <= 6) return 100;
  if (zoom <= 8) return 60;
  if (zoom <= 10) return 35;
  if (zoom <= 12) return 25;
  return 15;
}

export interface RazorpaySuccessPayload {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

export interface OpenRazorpayParams {
  order: RazorpayOrderResponse;
  chargerTitle: string;
  user?: AuthUser | null;
  onSuccess: (payload: RazorpaySuccessPayload) => void | Promise<void>;
  onDismiss: () => void;
  onFailure: (message: string) => void;
}

export function openRazorpayCheckout({
  order,
  chargerTitle,
  user,
  onSuccess,
  onDismiss,
  onFailure,
}: OpenRazorpayParams): boolean {
  if (typeof window === "undefined" || typeof window.Razorpay !== "function") {
    onFailure("Razorpay checkout could not load. Please refresh and try again.");
    return false;
  }

  let settled = false;
  const rzp = new window.Razorpay({
    key: order.key_id,
    amount: order.amount_paise,
    currency: "INR",
    name: "ChargeShare",
    description: `Charging session · ${chargerTitle}`,
    order_id: order.order_id,
    prefill: user
      ? {
          name: user.name || undefined,
          email: user.email || undefined,
        }
      : undefined,
    theme: {
      color: "#0071e3",
    },
    handler: (response) => {
      settled = true;
      void onSuccess(response);
    },
    modal: {
      ondismiss: () => {
        if (!settled) onDismiss();
      },
    },
  });

  rzp.on("payment.failed", (evt) => {
    settled = true;
    const desc =
      (evt as { error?: { description?: string } } | null)?.error?.description ??
      "Payment failed. You can retry before your hold expires.";
    onFailure(desc);
  });

  rzp.open();
  return true;
}
