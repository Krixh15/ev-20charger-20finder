import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router-dom";
import L, { type LeafletMouseEvent, type Map as LeafletMap, type Marker } from "leaflet";
import {
  AlertCircle,
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  Crosshair,
  Loader2,
  MapPin,
  Pause,
  Pencil,
  Play,
  PlugZap,
  Plus,
  RefreshCw,
  ShieldAlert,
  Star,
  Trash2,
  Wallet,
  X,
} from "lucide-react";
import type {
  BookingItem,
  BookingStatus,
  HostCharger,
  PlugType,
  RefundStatus,
} from "@shared/api";
import { useAuth } from "@/hooks/use-auth";
import { ApiError, apiFetch } from "@/lib/api";
import {
  formatBookingWindow,
  formatInr,
  isSafeImageUrl,
  PLUG_LABELS,
} from "@/lib/booking";
import { cn } from "@/lib/utils";

const PLUG_OPTIONS: { value: PlugType; label: string }[] = [
  { value: "type2", label: "Type 2" },
  { value: "ccs", label: "CCS" },
  { value: "chademo", label: "CHAdeMO" },
];

const BOOKING_STATUS_META: Record<BookingStatus, { label: string; className: string }> = {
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

const PIN_BOLT_SVG =
  '<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="M13 2L4.5 13h6l-1.5 9L19.5 11h-6L13 2z"/></svg>';

const PIN_ICON = L.divIcon({
  className: "cs-marker",
  html: `<span class="cs-marker-dot cs-marker-dot--private">${PIN_BOLT_SVG}</span>`,
  iconSize: [24, 24],
  iconAnchor: [12, 12],
});

const INDIA_FALLBACK_CENTER: [number, number] = [20.5937, 78.9629];
const PRICE_DECIMAL_RE = /^\d+(\.\d{1,2})?$/;

interface ChargerFormValues {
  title: string;
  address: string;
  lat: string;
  lng: string;
  plug_type: PlugType;
  price_per_hour: string;
  description: string;
  photo_url: string;
  is_active: boolean;
}

type FieldErrors = Partial<Record<keyof ChargerFormValues, string>>;

function emptyFormValues(): ChargerFormValues {
  return {
    title: "",
    address: "",
    lat: "",
    lng: "",
    plug_type: "type2",
    price_per_hour: "100.00",
    description: "",
    photo_url: "",
    is_active: true,
  };
}

function formValuesFromCharger(charger: HostCharger): ChargerFormValues {
  return {
    title: charger.title,
    address: charger.address,
    lat: charger.lat === null ? "" : String(charger.lat),
    lng: charger.lng === null ? "" : String(charger.lng),
    plug_type: charger.plug_type,
    price_per_hour: charger.price_per_hour,
    description: charger.description,
    photo_url: charger.photo_url,
    is_active: charger.is_active,
  };
}

function parseOptionalCoord(raw: string): number | null | "invalid" {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return "invalid";
  return num;
}

function validateChargerForm(values: ChargerFormValues): FieldErrors {
  const errors: FieldErrors = {};

  const title = values.title.trim();
  if (!title) {
    errors.title = "Title cannot be blank.";
  } else if (title.length > 200) {
    errors.title = "Title must be 200 characters or fewer.";
  }

  if (values.address.trim().length > 255) {
    errors.address = "Address must be 255 characters or fewer.";
  }

  const priceRaw = values.price_per_hour.trim();
  const priceNum = Number(priceRaw);
  if (!priceRaw || !PRICE_DECIMAL_RE.test(priceRaw) || !Number.isFinite(priceNum) || priceNum <= 0) {
    errors.price_per_hour = "Enter a positive hourly rate (up to 2 decimals).";
  } else if (priceNum > 999999.99) {
    errors.price_per_hour = "Rate cannot exceed ₹9,99,999.99 per hour.";
  }

  const latParsed = parseOptionalCoord(values.lat);
  const lngParsed = parseOptionalCoord(values.lng);
  if (latParsed === "invalid" || (latParsed !== null && (latParsed < -90 || latParsed > 90))) {
    errors.lat = "Latitude must be between -90 and 90.";
  }
  if (lngParsed === "invalid" || (lngParsed !== null && (lngParsed < -180 || lngParsed > 180))) {
    errors.lng = "Longitude must be between -180 and 180.";
  }
  if (!errors.lat && !errors.lng && (latParsed === null) !== (lngParsed === null)) {
    const msg = "Provide both latitude and longitude, or leave both blank.";
    if (latParsed === null) errors.lat = msg;
    if (lngParsed === null) errors.lng = msg;
  }

  const photo = values.photo_url.trim();
  if (photo) {
    if (photo.length > 500) {
      errors.photo_url = "Photo URL must be 500 characters or fewer.";
    } else if (!isSafeImageUrl(photo)) {
      errors.photo_url = "Photo URL must be an http(s) URL or relative path starting with /.";
    }
  }

  return errors;
}

function coordsEqual(a: number | null, b: number | null): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return a === b;
}

function hasLocationChanged(values: ChargerFormValues, original: HostCharger): boolean {
  if (values.address.trim() !== original.address) return true;
  const latParsed = parseOptionalCoord(values.lat);
  const lngParsed = parseOptionalCoord(values.lng);
  if (latParsed === "invalid" || lngParsed === "invalid") return true;
  if (!coordsEqual(latParsed, original.lat)) return true;
  if (!coordsEqual(lngParsed, original.lng)) return true;
  return false;
}

function mapApiFieldsToFormErrors(fields?: Record<string, string[]>): FieldErrors {
  if (!fields) return {};
  const mapped: FieldErrors = {};
  const keys: (keyof ChargerFormValues)[] = [
    "title",
    "address",
    "lat",
    "lng",
    "plug_type",
    "price_per_hour",
    "description",
    "photo_url",
    "is_active",
  ];
  for (const key of keys) {
    const messages = fields[key];
    if (messages && messages.length > 0) {
      mapped[key] = messages[0];
    }
  }
  return mapped;
}

function ChargerThumbnail({ photoUrl, title }: { photoUrl: string; title: string }) {
  const [failed, setFailed] = useState(false);
  const safeSrc = isSafeImageUrl(photoUrl) ? photoUrl.trim() : "";

  useEffect(() => {
    setFailed(false);
  }, [safeSrc]);

  if (safeSrc && !failed) {
    return (
      <img
        src={safeSrc}
        alt={title}
        onError={() => setFailed(true)}
        className="h-24 w-full shrink-0 rounded-2xl object-cover sm:h-24 sm:w-28"
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      className="flex h-24 w-full shrink-0 items-center justify-center rounded-2xl bg-secondary text-muted-foreground sm:w-28"
    >
      <PlugZap className="h-7 w-7" strokeWidth={1.6} />
    </div>
  );
}

function LocationPinPicker({
  lat,
  lng,
  onPick,
}: {
  lat: string;
  lng: string;
  onPick: (nextLat: number, nextLng: number) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const markerRef = useRef<Marker | null>(null);
  const onPickRef = useRef(onPick);

  useEffect(() => {
    onPickRef.current = onPick;
  }, [onPick]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const initialLat = parseOptionalCoord(lat);
    const initialLng = parseOptionalCoord(lng);
    const hasCoords =
      typeof initialLat === "number" &&
      typeof initialLng === "number" &&
      initialLat >= -90 &&
      initialLat <= 90 &&
      initialLng >= -180 &&
      initialLng <= 180;

    const map = L.map(container, {
      center: hasCoords ? [initialLat, initialLng] : INDIA_FALLBACK_CENTER,
      zoom: hasCoords ? 14 : 4,
      scrollWheelZoom: false,
    });

    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
      maxZoom: 19,
    }).addTo(map);

    if (hasCoords) {
      markerRef.current = L.marker([initialLat, initialLng], { icon: PIN_ICON }).addTo(map);
    }

    const handleClick = (evt: LeafletMouseEvent) => {
      const nextLat = Number(evt.latlng.lat.toFixed(6));
      const nextLng = Number(evt.latlng.lng.toFixed(6));
      onPickRef.current(nextLat, nextLng);
    };
    map.on("click", handleClick);

    mapRef.current = map;
    const resizeTimer = window.setTimeout(() => map.invalidateSize(), 180);

    return () => {
      window.clearTimeout(resizeTimer);
      map.off("click", handleClick);
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
    // Only initialize map once when modal mounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const parsedLat = parseOptionalCoord(lat);
    const parsedLng = parseOptionalCoord(lng);
    const valid =
      typeof parsedLat === "number" &&
      typeof parsedLng === "number" &&
      parsedLat >= -90 &&
      parsedLat <= 90 &&
      parsedLng >= -180 &&
      parsedLng <= 180;

    if (!valid) {
      if (markerRef.current) {
        markerRef.current.remove();
        markerRef.current = null;
      }
      return;
    }

    if (markerRef.current) {
      markerRef.current.setLatLng([parsedLat, parsedLng]);
    } else {
      markerRef.current = L.marker([parsedLat, parsedLng], { icon: PIN_ICON }).addTo(map);
    }

    if (!map.getBounds().contains([parsedLat, parsedLng])) {
      map.setView([parsedLat, parsedLng], Math.max(map.getZoom(), 13), { animate: true });
    }
  }, [lat, lng]);

  return (
    <div className="overflow-hidden rounded-2xl border border-black/[0.08] dark:border-white/[0.12]">
      <div ref={containerRef} className="h-44 w-full bg-secondary" />
      <p className="border-t border-black/[0.06] bg-secondary/50 px-3 py-1.5 text-[11px] text-muted-foreground dark:border-white/[0.08]">
        Click the map to place or adjust the station pin.
      </p>
    </div>
  );
}

function HostAccessNotice({ title, description }: { title: string; description: string }) {
  return (
    <main className="mx-auto flex min-h-[calc(100vh-3.5rem)] w-full max-w-xl items-center justify-center px-4 py-16">
      <div className="w-full animate-fade-up rounded-3xl surface-hairline bg-card p-10 text-center shadow-apple">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-secondary text-foreground">
          <ShieldAlert className="h-6 w-6" strokeWidth={1.8} aria-hidden="true" />
        </div>
        <h1 className="mt-5 text-2xl font-semibold tracking-display text-foreground">{title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{description}</p>
        <Link
          to="/"
          className="mt-6 inline-flex h-10 items-center gap-1.5 rounded-full bg-primary px-5 text-sm font-medium text-primary-foreground shadow-sm transition-all ease-apple hover:brightness-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to explorer
        </Link>
      </div>
    </main>
  );
}

const INPUT_CLASS =
  "h-10 w-full rounded-xl border border-input bg-background px-3.5 text-sm text-foreground placeholder:text-muted-foreground/70 transition-all ease-apple focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20";

export default function HostDashboard() {
  const { user, isLoading: authLoading } = useAuth();

  const [chargers, setChargers] = useState<HostCharger[]>([]);
  const [bookings, setBookings] = useState<BookingItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);

  const [busyChargerId, setBusyChargerId] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingCharger, setEditingCharger] = useState<HostCharger | null>(null);
  const [formValues, setFormValues] = useState<ChargerFormValues>(emptyFormValues);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isLocating, setIsLocating] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);

  const isHost = user?.role === "host";

  const loadData = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const [chargersData, bookingsData] = await Promise.all([
        apiFetch<HostCharger[]>("/api/host/chargers/"),
        apiFetch<BookingItem[]>("/api/bookings/?scope=host"),
      ]);
      setChargers(chargersData);
      setBookings(bookingsData);
    } catch (err) {
      setLoadError(
        err instanceof ApiError
          ? err.message
          : "Could not load your host dashboard right now.",
      );
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authLoading || !isHost) return;
    void loadData();
  }, [authLoading, isHost, loadData]);

  useEffect(() => {
    if (!isFormOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isSaving) {
        setIsFormOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isFormOpen, isSaving]);

  useEffect(() => {
    setPreviewFailed(false);
  }, [formValues.photo_url]);

  const approvedCount = useMemo(() => chargers.filter((c) => c.is_approved).length, [chargers]);
  const activeCount = useMemo(() => chargers.filter((c) => c.is_active).length, [chargers]);
  const confirmedBookingsCount = useMemo(
    () => bookings.filter((b) => b.status === "paid").length,
    [bookings],
  );

  const editingLocationChanged = useMemo(
    () => (editingCharger ? hasLocationChanged(formValues, editingCharger) : false),
    [editingCharger, formValues],
  );

  const safePreviewUrl = useMemo(
    () => (isSafeImageUrl(formValues.photo_url) ? formValues.photo_url.trim() : ""),
    [formValues.photo_url],
  );

  const openCreateForm = () => {
    setEditingCharger(null);
    setFormValues(emptyFormValues());
    setFieldErrors({});
    setFormError(null);
    setIsFormOpen(true);
  };

  const openEditForm = (charger: HostCharger) => {
    setEditingCharger(charger);
    setFormValues(formValuesFromCharger(charger));
    setFieldErrors({});
    setFormError(null);
    setIsFormOpen(true);
  };

  const closeForm = () => {
    if (isSaving) return;
    setIsFormOpen(false);
  };

  const updateField = <K extends keyof ChargerFormValues>(
    key: K,
    value: ChargerFormValues[K],
  ) => {
    setFormValues((prev) => ({ ...prev, [key]: value }));
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const handleUseMyLocation = () => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setFormError("Geolocation is not supported in this browser.");
      return;
    }
    setIsLocating(true);
    setFormError(null);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setIsLocating(false);
        updateField("lat", position.coords.latitude.toFixed(6));
        updateField("lng", position.coords.longitude.toFixed(6));
      },
      () => {
        setIsLocating(false);
        setFormError("Unable to read your location. Enter coordinates or pick on the map.");
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  };

  const handleFormSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    setBannerSuccess(null);
    setBannerError(null);

    const validationErrors = validateChargerForm(formValues);
    if (Object.keys(validationErrors).length > 0) {
      setFieldErrors(validationErrors);
      setFormError("Please fix the highlighted fields and try again.");
      return;
    }

    const latParsed = parseOptionalCoord(formValues.lat) as number | null;
    const lngParsed = parseOptionalCoord(formValues.lng) as number | null;
    const cleanTitle = formValues.title.trim();
    const cleanAddress = formValues.address.trim();
    const cleanDescription = formValues.description.trim();
    const cleanPhotoUrl = formValues.photo_url.trim();
    const cleanPrice = Number(formValues.price_per_hour.trim()).toFixed(2);

    setIsSaving(true);
    try {
      if (editingCharger) {
        const patch: Record<string, unknown> = {};
        if (cleanTitle !== editingCharger.title) patch.title = cleanTitle;
        if (cleanAddress !== editingCharger.address) patch.address = cleanAddress;
        if (!coordsEqual(latParsed, editingCharger.lat)) patch.lat = latParsed;
        if (!coordsEqual(lngParsed, editingCharger.lng)) patch.lng = lngParsed;
        if (formValues.plug_type !== editingCharger.plug_type) {
          patch.plug_type = formValues.plug_type;
        }
        if (cleanPrice !== editingCharger.price_per_hour) patch.price_per_hour = cleanPrice;
        if (cleanDescription !== editingCharger.description) patch.description = cleanDescription;
        if (cleanPhotoUrl !== editingCharger.photo_url) patch.photo_url = cleanPhotoUrl;
        if (formValues.is_active !== editingCharger.is_active) {
          patch.is_active = formValues.is_active;
        }

        if (Object.keys(patch).length === 0) {
          setIsFormOpen(false);
          return;
        }

        const updated = await apiFetch<HostCharger>(`/api/host/chargers/${editingCharger.id}/`, {
          method: "PATCH",
          body: JSON.stringify(patch),
        });
        setChargers((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
        setIsFormOpen(false);
        const approvalReset = editingCharger.is_approved && !updated.is_approved;
        setBannerSuccess(
          approvalReset
            ? `Updated "${updated.title}". Because the location changed, approval was reset until an admin reviews it.`
            : `Updated "${updated.title}".`,
        );
      } else {
        const created = await apiFetch<HostCharger>("/api/host/chargers/", {
          method: "POST",
          body: JSON.stringify({
            title: cleanTitle,
            address: cleanAddress,
            lat: latParsed,
            lng: lngParsed,
            plug_type: formValues.plug_type,
            price_per_hour: cleanPrice,
            description: cleanDescription,
            photo_url: cleanPhotoUrl,
            is_active: formValues.is_active,
          }),
        });
        setChargers((prev) => [created, ...prev]);
        setIsFormOpen(false);
        setBannerSuccess(
          `Added "${created.title}". It will remain hidden until an admin approves it.`,
        );
      }
    } catch (err) {
      if (err instanceof ApiError) {
        const mapped = mapApiFieldsToFormErrors(err.fields);
        if (Object.keys(mapped).length > 0) {
          setFieldErrors(mapped);
        }
        setFormError(err.message);
      } else {
        setFormError("Could not save charger right now. Please try again.");
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleToggleActive = async (charger: HostCharger) => {
    setBusyChargerId(charger.id);
    setBannerError(null);
    setBannerSuccess(null);
    try {
      const updated = await apiFetch<HostCharger>(`/api/host/chargers/${charger.id}/`, {
        method: "PATCH",
        body: JSON.stringify({ is_active: !charger.is_active }),
      });
      setChargers((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      setBannerSuccess(
        updated.is_active
          ? `Resumed "${updated.title}".`
          : `Paused "${updated.title}". New bookings are temporarily turned off.`,
      );
    } catch (err) {
      setBannerError(
        err instanceof ApiError ? err.message : "Could not update charger status.",
      );
    } finally {
      setBusyChargerId(null);
    }
  };

  const handleDeleteCharger = async (charger: HostCharger) => {
    setBusyChargerId(charger.id);
    setBannerError(null);
    setBannerSuccess(null);
    try {
      await apiFetch<void>(`/api/host/chargers/${charger.id}/`, {
        method: "DELETE",
      });
      setChargers((prev) => prev.filter((c) => c.id !== charger.id));
      setConfirmDeleteId(null);
      setBannerSuccess(`Deleted "${charger.title}".`);
    } catch (err) {
      setConfirmDeleteId(null);
      setBannerError(
        err instanceof ApiError ? err.message : "Could not delete this charger right now.",
      );
    } finally {
      setBusyChargerId(null);
    }
  };

  if (!authLoading && !user) {
    return <Navigate to="/login" state={{ from: "/host" }} replace />;
  }

  if (!authLoading && user && user.role !== "host") {
    return (
      <HostAccessNotice
        title="Host account required"
        description="This workspace is reserved for ChargeShare hosts who list private charging stations. Explore and book chargers from the main map."
      />
    );
  }

  return (
    <main className="mx-auto w-full max-w-5xl px-4 pb-20 pt-10 sm:px-6 sm:pt-12">
      <div className="flex animate-fade-up flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <h1 className="text-3xl font-semibold tracking-display text-foreground sm:text-4xl">
            Host Dashboard
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Manage your listed chargers, control availability, and review incoming bookings.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            to="/host/wallet"
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-black/[0.08] bg-card px-4 text-xs font-medium text-foreground shadow-sm transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-white/[0.12]"
          >
            <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
            Wallet
          </Link>
          <button
            type="button"
            onClick={() => void loadData()}
            disabled={isLoading || authLoading}
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-black/[0.08] bg-card px-3.5 text-xs font-medium text-foreground shadow-sm transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 dark:border-white/[0.12]"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", isLoading && "animate-spin")} aria-hidden="true" />
            Refresh
          </button>
          <button
            type="button"
            onClick={openCreateForm}
            disabled={authLoading}
            className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-medium text-primary-foreground shadow-sm transition-all ease-apple hover:brightness-105 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-60"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Add Charger
          </button>
        </div>
      </div>

      {user && !user.is_approved && (
        <div
          role="status"
          className="mt-6 flex animate-fade-up items-start gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3.5 text-amber-900 dark:text-amber-100"
        >
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-300" aria-hidden="true" />
          <div className="space-y-0.5 text-sm">
            <p className="font-semibold">Pending Admin Approval</p>
            <p className="text-xs leading-relaxed text-amber-800 dark:text-amber-200">
              You can create and prepare draft chargers now. Draft chargers stay hidden from
              drivers until an admin approves both your account and each charger.
            </p>
          </div>
        </div>
      )}

      {bannerSuccess && (
        <div
          role="status"
          className="mt-6 flex animate-fade-up items-start gap-2.5 rounded-2xl border border-emerald-500/25 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-200"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{bannerSuccess}</span>
        </div>
      )}

      {(bannerError || loadError) && (
        <div
          role="alert"
          className="mt-6 flex animate-fade-up items-start gap-2.5 rounded-2xl border border-destructive/25 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{bannerError ?? loadError}</span>
        </div>
      )}

      <section aria-label="Overview" className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-3">
        {authLoading || isLoading ? (
          [0, 1, 2].map((i) => (
            <div
              key={i}
              aria-hidden="true"
              className="h-24 animate-pulse rounded-3xl surface-hairline bg-card"
            />
          ))
        ) : (
          <>
            <div className="rounded-3xl surface-hairline bg-card p-5 shadow-apple-sm">
              <p className="text-xs font-medium text-muted-foreground">Listed chargers</p>
              <p className="mt-2 text-3xl font-semibold tabular-nums tracking-display text-foreground">
                {chargers.length}
              </p>
              <p className="mt-1 text-xs tabular-nums text-muted-foreground">
                {approvedCount} approved
              </p>
            </div>
            <div className="rounded-3xl surface-hairline bg-card p-5 shadow-apple-sm">
              <p className="text-xs font-medium text-muted-foreground">Active listings</p>
              <p className="mt-2 text-3xl font-semibold tabular-nums tracking-display text-foreground">
                {activeCount}
              </p>
              <p className="mt-1 text-xs tabular-nums text-muted-foreground">
                {Math.max(0, chargers.length - activeCount)} paused
              </p>
            </div>
            <div className="rounded-3xl surface-hairline bg-card p-5 shadow-apple-sm">
              <p className="text-xs font-medium text-muted-foreground">Incoming bookings</p>
              <p className="mt-2 text-3xl font-semibold tabular-nums tracking-display text-foreground">
                {confirmedBookingsCount}
              </p>
              <p className="mt-1 text-xs tabular-nums text-muted-foreground">
                {bookings.length} total recorded
              </p>
            </div>
          </>
        )}
      </section>

      <section aria-labelledby="my-chargers-heading" className="mt-12">
        <div className="flex items-center justify-between gap-4">
          <h2
            id="my-chargers-heading"
            className="text-xl font-semibold tracking-display text-foreground"
          >
            Your Chargers
          </h2>
          {!isLoading && chargers.length > 0 && (
            <span className="rounded-full bg-secondary px-3 py-1 text-xs font-medium tabular-nums text-muted-foreground">
              {chargers.length} {chargers.length === 1 ? "station" : "stations"}
            </span>
          )}
        </div>

        <div className="mt-4 space-y-4">
          {authLoading || isLoading ? (
            [0, 1].map((i) => (
              <div
                key={i}
                aria-hidden="true"
                className="h-36 animate-pulse rounded-3xl surface-hairline bg-card"
              />
            ))
          ) : chargers.length === 0 ? (
            <div className="animate-fade-up rounded-3xl surface-hairline bg-card p-12 text-center shadow-apple-sm">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-secondary text-muted-foreground">
                <PlugZap className="h-7 w-7" strokeWidth={1.7} aria-hidden="true" />
              </div>
              <h3 className="mt-5 text-lg font-semibold tracking-display text-foreground">
                No chargers listed yet
              </h3>
              <p className="mx-auto mt-2 max-w-sm text-sm text-muted-foreground">
                Add your home or commercial EV charger with hourly pricing and plug details to
                start welcoming drivers.
              </p>
              <button
                type="button"
                onClick={openCreateForm}
                className="mt-6 inline-flex h-10 items-center gap-1.5 rounded-full bg-primary px-6 text-sm font-medium text-primary-foreground shadow-sm transition-all ease-apple hover:brightness-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Add your first charger
              </button>
            </div>
          ) : (
            chargers.map((charger, index) => {
              const isBusy = busyChargerId === charger.id;
              const showDeleteConfirm = confirmDeleteId === charger.id;

              return (
                <article
                  key={charger.id}
                  style={{ animationDelay: `${Math.min(index * 40, 200)}ms` }}
                  className="animate-fade-up rounded-3xl surface-hairline bg-card p-5 shadow-apple-sm transition-all duration-300 ease-apple hover:shadow-apple sm:p-6"
                >
                  <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
                    <ChargerThumbnail photoUrl={charger.photo_url} title={charger.title} />

                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={cn(
                            "inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold",
                            charger.is_approved
                              ? "bg-emerald-500/[0.12] text-emerald-700 dark:text-emerald-300"
                              : "bg-amber-500/[0.12] text-amber-800 dark:text-amber-200",
                          )}
                        >
                          {charger.is_approved ? "Approved" : "Pending approval"}
                        </span>
                        <span
                          className={cn(
                            "inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold",
                            charger.is_active
                              ? "bg-[#0071e3]/[0.12] text-[#0071e3] dark:bg-[#0a84ff]/20 dark:text-[#60a5fa]"
                              : "bg-secondary text-muted-foreground",
                          )}
                        >
                          {charger.is_active ? "Active" : "Paused"}
                        </span>
                        {charger.is_busy_now && (
                          <span className="inline-flex items-center rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-200">
                            In use now
                          </span>
                        )}
                        <span className="rounded-full bg-secondary px-2.5 py-0.5 text-[11px] font-medium text-foreground">
                          {PLUG_LABELS[charger.plug_type]}
                        </span>
                      </div>

                      <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between">
                        <h3 className="truncate text-lg font-semibold tracking-tight text-foreground">
                          {charger.title}
                        </h3>
                        <p className="shrink-0 text-base font-semibold tabular-nums text-foreground">
                          {formatInr(charger.price_per_hour)}
                          <span className="text-xs font-normal text-muted-foreground">/hr</span>
                        </p>
                      </div>

                      {charger.address && (
                        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                          <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span className="truncate">{charger.address}</span>
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                        <span className="inline-flex items-center gap-1 tabular-nums">
                          <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" aria-hidden="true" />
                          {charger.rating.toFixed(1)}
                        </span>
                        {charger.lat !== null && charger.lng !== null ? (
                          <span className="tabular-nums">
                            {charger.lat.toFixed(4)}, {charger.lng.toFixed(4)}
                          </span>
                        ) : (
                          <span>No map pin set</span>
                        )}
                      </div>

                      {charger.description && (
                        <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                          {charger.description}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-2 pt-2">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleToggleActive(charger)}
                          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-black/[0.08] bg-background px-3.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 dark:border-white/[0.12]"
                        >
                          {isBusy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : charger.is_active ? (
                            <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <Play className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          {charger.is_active ? "Pause" : "Resume"}
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => openEditForm(charger)}
                          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-black/[0.08] bg-background px-3.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 dark:border-white/[0.12]"
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          Edit
                        </button>
                        {!showDeleteConfirm && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => {
                              setConfirmDeleteId(charger.id);
                              setBannerError(null);
                            }}
                            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-destructive/25 bg-destructive/5 px-3.5 text-xs font-medium text-destructive transition-colors hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            Delete
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {showDeleteConfirm && (
                    <div className="mt-4 flex flex-col gap-3 rounded-2xl border border-destructive/25 bg-destructive/5 p-4 sm:flex-row sm:items-center sm:justify-between">
                      <p className="text-xs font-medium text-foreground">
                        Delete <span className="font-semibold">{charger.title}</span> permanently?
                        Chargers with existing bookings cannot be deleted.
                      </p>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDeleteCharger(charger)}
                          className="inline-flex h-8 items-center gap-1.5 rounded-full bg-destructive px-4 text-xs font-medium text-destructive-foreground transition-all hover:brightness-105 disabled:opacity-60"
                        >
                          {isBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                          Confirm delete
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setConfirmDeleteId(null)}
                          className="inline-flex h-8 items-center rounded-full border border-black/[0.08] bg-background px-3.5 text-xs font-medium text-foreground hover:bg-secondary dark:border-white/[0.12]"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              );
            })
          )}
        </div>
      </section>

      <section aria-labelledby="incoming-bookings-heading" className="mt-14">
        <div className="flex items-center justify-between gap-4">
          <h2
            id="incoming-bookings-heading"
            className="text-xl font-semibold tracking-display text-foreground"
          >
            Incoming Bookings
          </h2>
          {!isLoading && bookings.length > 0 && (
            <span className="rounded-full bg-secondary px-3 py-1 text-xs font-medium tabular-nums text-muted-foreground">
              {bookings.length} {bookings.length === 1 ? "booking" : "bookings"}
            </span>
          )}
        </div>

        <div className="mt-4 space-y-3">
          {authLoading || isLoading ? (
            [0, 1].map((i) => (
              <div
                key={i}
                aria-hidden="true"
                className="h-24 animate-pulse rounded-3xl surface-hairline bg-card"
              />
            ))
          ) : bookings.length === 0 ? (
            <div className="rounded-3xl surface-hairline bg-card p-10 text-center shadow-apple-sm">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-secondary text-muted-foreground">
                <CalendarClock className="h-6 w-6" strokeWidth={1.7} aria-hidden="true" />
              </div>
              <p className="mt-4 text-sm font-medium text-foreground">No incoming bookings yet</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Once drivers book your approved chargers, their sessions and earnings will appear
                here.
              </p>
            </div>
          ) : (
            bookings.map((booking) => {
              const statusMeta = BOOKING_STATUS_META[booking.status];
              return (
                <article
                  key={booking.id}
                  className="rounded-3xl surface-hairline bg-card p-5 shadow-apple-sm transition-shadow hover:shadow-apple"
                >
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={cn(
                            "inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold",
                            statusMeta.className,
                          )}
                        >
                          {statusMeta.label}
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
                        <span className="text-[11px] tabular-nums text-muted-foreground">
                          #{booking.id}
                        </span>
                      </div>

                      <p className="truncate text-sm font-semibold text-foreground">
                        {booking.charger_title}
                        <span className="font-normal text-muted-foreground">
                          {" "}
                          · Driver: {booking.driver_name}
                        </span>
                      </p>

                      <p className="flex items-center gap-1.5 text-xs tabular-nums text-muted-foreground">
                        <CalendarClock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>{formatBookingWindow(booking.start, booking.end)}</span>
                      </p>
                    </div>

                    <div className="flex shrink-0 items-baseline justify-between gap-4 border-t border-black/[0.06] pt-3 dark:border-white/[0.08] sm:flex-col sm:items-end sm:gap-0.5 sm:border-t-0 sm:pt-0">
                      <p className="text-xs text-muted-foreground sm:hidden">Host earning</p>
                      <div className="text-right">
                        <p className="text-lg font-semibold tabular-nums tracking-tight text-emerald-700 dark:text-emerald-300">
                          {formatInr(booking.host_earning)}
                        </p>
                        <p className="text-[11px] tabular-nums text-muted-foreground">
                          {formatInr(booking.amount)} gross · {formatInr(booking.platform_fee)} fee
                        </p>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })
          )}
        </div>
      </section>

      {isFormOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm"
          onClick={(event) => {
            if (event.target === event.currentTarget) closeForm();
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="charger-form-title"
            className="flex max-h-[90vh] w-full max-w-2xl animate-scale-in flex-col overflow-hidden rounded-3xl surface-hairline bg-card shadow-apple"
          >
            <div className="flex items-center justify-between border-b border-black/[0.06] px-6 py-4 dark:border-white/[0.08]">
              <div>
                <h2
                  id="charger-form-title"
                  className="text-lg font-semibold tracking-display text-foreground"
                >
                  {editingCharger ? "Edit Charger" : "Add Charger"}
                </h2>
                <p className="text-xs text-muted-foreground">
                  {editingCharger
                    ? "Update station details, hourly pricing, or availability."
                    : "New chargers start pending admin approval before appearing on the map."}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close charger form"
                onClick={closeForm}
                disabled={isSaving}
                className="flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <form
              onSubmit={(e) => void handleFormSubmit(e)}
              noValidate
              className="flex flex-1 flex-col overflow-hidden"
            >
              <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
                {formError && (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 rounded-2xl border border-destructive/25 bg-destructive/10 px-4 py-3 text-sm text-destructive"
                  >
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{formError}</span>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5 sm:col-span-2">
                    <label
                      htmlFor="charger-title"
                      className="block text-xs font-medium text-foreground"
                    >
                      Title
                    </label>
                    <input
                      id="charger-title"
                      type="text"
                      maxLength={200}
                      required
                      value={formValues.title}
                      onChange={(e) => updateField("title", e.target.value)}
                      placeholder="Indiranagar Covered Home Charger"
                      className={INPUT_CLASS}
                    />
                    {fieldErrors.title && (
                      <p className="text-xs text-destructive">{fieldErrors.title}</p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <span className="block text-xs font-medium text-foreground">Plug type</span>
                    <div
                      role="group"
                      aria-label="Plug type"
                      className="grid grid-cols-3 gap-1 rounded-xl bg-secondary p-1"
                    >
                      {PLUG_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => updateField("plug_type", opt.value)}
                          className={cn(
                            "h-8 rounded-lg text-xs font-medium transition-all ease-apple focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                            formValues.plug_type === opt.value
                              ? "bg-card text-foreground shadow-sm"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    {fieldErrors.plug_type && (
                      <p className="text-xs text-destructive">{fieldErrors.plug_type}</p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="charger-price"
                      className="block text-xs font-medium text-foreground"
                    >
                      Price per hour (₹)
                    </label>
                    <input
                      id="charger-price"
                      type="text"
                      inputMode="decimal"
                      required
                      value={formValues.price_per_hour}
                      onChange={(e) => updateField("price_per_hour", e.target.value)}
                      placeholder="120.00"
                      className={cn(INPUT_CLASS, "tabular-nums")}
                    />
                    {fieldErrors.price_per_hour && (
                      <p className="text-xs text-destructive">{fieldErrors.price_per_hour}</p>
                    )}
                  </div>
                </div>

                <div className="space-y-3 rounded-2xl border border-black/[0.06] bg-secondary/40 p-4 dark:border-white/[0.08]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-foreground">Location</span>
                    <button
                      type="button"
                      onClick={handleUseMyLocation}
                      disabled={isLocating}
                      className="inline-flex h-7 items-center gap-1.5 rounded-full border border-black/[0.08] bg-card px-3 text-[11px] font-medium text-foreground shadow-sm transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 dark:border-white/[0.12]"
                    >
                      {isLocating ? (
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                      ) : (
                        <Crosshair className="h-3 w-3" aria-hidden="true" />
                      )}
                      Use my location
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="charger-address"
                      className="block text-xs font-medium text-foreground"
                    >
                      Address
                    </label>
                    <input
                      id="charger-address"
                      type="text"
                      maxLength={255}
                      value={formValues.address}
                      onChange={(e) => updateField("address", e.target.value)}
                      placeholder="12th Main Road, Indiranagar, Bengaluru"
                      className={INPUT_CLASS}
                    />
                    {fieldErrors.address && (
                      <p className="text-xs text-destructive">{fieldErrors.address}</p>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="charger-lat"
                        className="block text-xs font-medium text-foreground"
                      >
                        Latitude
                      </label>
                      <input
                        id="charger-lat"
                        type="text"
                        inputMode="decimal"
                        value={formValues.lat}
                        onChange={(e) => updateField("lat", e.target.value)}
                        placeholder="12.971600"
                        className={cn(INPUT_CLASS, "tabular-nums")}
                      />
                      {fieldErrors.lat && (
                        <p className="text-xs text-destructive">{fieldErrors.lat}</p>
                      )}
                    </div>
                    <div className="space-y-1.5">
                      <label
                        htmlFor="charger-lng"
                        className="block text-xs font-medium text-foreground"
                      >
                        Longitude
                      </label>
                      <input
                        id="charger-lng"
                        type="text"
                        inputMode="decimal"
                        value={formValues.lng}
                        onChange={(e) => updateField("lng", e.target.value)}
                        placeholder="77.594600"
                        className={cn(INPUT_CLASS, "tabular-nums")}
                      />
                      {fieldErrors.lng && (
                        <p className="text-xs text-destructive">{fieldErrors.lng}</p>
                      )}
                    </div>
                  </div>

                  <LocationPinPicker
                    lat={formValues.lat}
                    lng={formValues.lng}
                    onPick={(nextLat, nextLng) => {
                      updateField("lat", String(nextLat));
                      updateField("lng", String(nextLng));
                    }}
                  />

                  {editingCharger?.is_approved && (
                    <div
                      className={cn(
                        "flex items-start gap-2 rounded-xl border px-3 py-2.5 text-xs",
                        editingLocationChanged
                          ? "border-amber-500/35 bg-amber-500/15 text-amber-900 dark:text-amber-100"
                          : "border-black/[0.08] bg-card text-muted-foreground dark:border-white/[0.12]",
                      )}
                    >
                      <ShieldAlert
                        className={cn(
                          "mt-0.5 h-3.5 w-3.5 shrink-0",
                          editingLocationChanged && "text-amber-600 dark:text-amber-300",
                        )}
                        aria-hidden="true"
                      />
                      <span>
                        {editingLocationChanged
                          ? "Location changed: saving will reset this charger's approval status until an admin reviews the new address and coordinates."
                          : "Editing the address, latitude, or longitude on an approved charger resets its approval status until reviewed again."}
                      </span>
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="charger-description"
                    className="block text-xs font-medium text-foreground"
                  >
                    Description
                  </label>
                  <textarea
                    id="charger-description"
                    rows={3}
                    value={formValues.description}
                    onChange={(e) => updateField("description", e.target.value)}
                    placeholder="Gate entry instructions, covered parking, max kW output, or access hours."
                    className="w-full rounded-xl border border-input bg-background px-3.5 py-2.5 text-sm text-foreground placeholder:text-muted-foreground/70 transition-all ease-apple focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                  {fieldErrors.description && (
                    <p className="text-xs text-destructive">{fieldErrors.description}</p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="charger-photo"
                    className="block text-xs font-medium text-foreground"
                  >
                    Photo URL
                  </label>
                  <input
                    id="charger-photo"
                    type="text"
                    maxLength={500}
                    value={formValues.photo_url}
                    onChange={(e) => updateField("photo_url", e.target.value)}
                    placeholder="https://example.com/charger.jpg or /static/charger.jpg"
                    className={INPUT_CLASS}
                  />
                  {fieldErrors.photo_url && (
                    <p className="text-xs text-destructive">{fieldErrors.photo_url}</p>
                  )}
                  {safePreviewUrl && !previewFailed && (
                    <div className="mt-2 overflow-hidden rounded-2xl border border-black/[0.06] dark:border-white/[0.08]">
                      <img
                        src={safePreviewUrl}
                        alt="Charger preview"
                        onError={() => setPreviewFailed(true)}
                        className="h-32 w-full object-cover"
                      />
                    </div>
                  )}
                </div>

                <label className="flex cursor-pointer items-center justify-between gap-4 rounded-2xl border border-black/[0.06] bg-secondary/40 px-4 py-3 dark:border-white/[0.08]">
                  <div>
                    <p className="text-xs font-semibold text-foreground">Listing active</p>
                    <p className="text-[11px] text-muted-foreground">
                      When paused, drivers cannot book new slots on this charger.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={formValues.is_active}
                    onChange={(e) => updateField("is_active", e.target.checked)}
                    className="h-4 w-4 rounded border-input accent-primary focus:ring-2 focus:ring-primary/20"
                  />
                </label>
              </div>

              <div className="flex items-center justify-end gap-2.5 border-t border-black/[0.06] bg-card px-6 py-4 dark:border-white/[0.08]">
                <button
                  type="button"
                  onClick={closeForm}
                  disabled={isSaving}
                  className="inline-flex h-9 items-center rounded-full border border-black/[0.08] bg-background px-4 text-xs font-medium text-foreground transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 dark:border-white/[0.12]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSaving}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-5 text-xs font-medium text-primary-foreground shadow-sm transition-all ease-apple hover:brightness-105 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-60"
                >
                  {isSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                  {editingCharger ? "Save Changes" : "Create Charger"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </main>
  );
}
