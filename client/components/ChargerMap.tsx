import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import L, { type DivIcon, type LayerGroup, type Map as LeafletMap } from "leaflet";
import {
  AlertTriangle,
  ArrowUpRight,
  Crosshair,
  Loader2,
  MapPin,
  PlugZap,
  Star,
} from "lucide-react";
import type { ChargersApiResponse, PrivateCharger, PublicCharger } from "@shared/api";
import { ApiError, apiFetch } from "@/lib/api";
import {
  buildChargersQuery,
  distanceKmForZoom,
  formatInr,
  isSafeImageUrl,
  PLUG_LABELS,
  type PlugFilter,
  type PricingFilter,
} from "@/lib/booking";
import { cn } from "@/lib/utils";

interface MapPreset {
  label: string;
  lat: number;
  lng: number;
  zoom: number;
}

const INDIA_CENTER: MapPreset = { label: "All India", lat: 20.5937, lng: 78.9629, zoom: 5 };

const CITY_PRESETS: MapPreset[] = [
  INDIA_CENTER,
  { label: "Bengaluru", lat: 12.9716, lng: 77.5946, zoom: 12 },
  { label: "Mumbai", lat: 19.076, lng: 72.8777, zoom: 12 },
  { label: "Delhi", lat: 28.6139, lng: 77.209, zoom: 12 },
  { label: "Hyderabad", lat: 17.385, lng: 78.4867, zoom: 12 },
  { label: "Chennai", lat: 13.0827, lng: 80.2707, zoom: 12 },
  { label: "Pune", lat: 18.5204, lng: 73.8567, zoom: 12 },
];

const PRICING_OPTIONS: { value: PricingFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "private", label: "Private (Bookable)" },
  { value: "free", label: "Public Free" },
  { value: "paid", label: "Public Paid" },
];

const PLUG_OPTIONS: { value: PlugFilter; label: string }[] = [
  { value: "all", label: "All plugs" },
  { value: "type2", label: "Type 2" },
  { value: "ccs", label: "CCS" },
  { value: "chademo", label: "CHAdeMO" },
];

const BOLT_SVG =
  '<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="M13 2L4.5 13h6l-1.5 9L19.5 11h-6L13 2z"/></svg>';

const MARKER_ICONS = {
  privateAvailable: L.divIcon({
    className: "cs-marker",
    html: `<span class="cs-marker-dot cs-marker-dot--private">${BOLT_SVG}</span>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
    popupAnchor: [0, -14],
  }),
  privateBusy: L.divIcon({
    className: "cs-marker",
    html: `<span class="cs-marker-dot cs-marker-dot--private-busy">${BOLT_SVG}</span>`,
    iconSize: [22, 22],
    iconAnchor: [11, 11],
    popupAnchor: [0, -13],
  }),
  publicFree: L.divIcon({
    className: "cs-marker",
    html: '<span class="cs-marker-dot cs-marker-dot--free"></span>',
    iconSize: [18, 18],
    iconAnchor: [9, 9],
    popupAnchor: [0, -11],
  }),
  publicPaid: L.divIcon({
    className: "cs-marker",
    html: '<span class="cs-marker-dot cs-marker-dot--paid"></span>',
    iconSize: [18, 18],
    iconAnchor: [9, 9],
    popupAnchor: [0, -11],
  }),
  publicUnknown: L.divIcon({
    className: "cs-marker",
    html: '<span class="cs-marker-dot cs-marker-dot--unknown"></span>',
    iconSize: [18, 18],
    iconAnchor: [9, 9],
    popupAnchor: [0, -11],
  }),
};

function makeEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function createPrivatePopupNode(
  charger: PrivateCharger,
  onBook: (chargerId: number) => void,
): HTMLElement {
  const root = makeEl("div", "space-y-2 text-xs");

  const header = makeEl("div", "flex items-center justify-between gap-2");
  const badge = makeEl(
    "span",
    "inline-flex items-center rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300",
    "Private Bookable",
  );
  const price = makeEl(
    "span",
    "font-semibold tabular-nums text-foreground",
    `${formatInr(charger.price_per_hour)}/hr`,
  );
  header.append(badge, price);

  const info = makeEl("div", "");
  const title = makeEl("p", "text-sm font-semibold leading-snug text-foreground", charger.title);
  const address = makeEl("p", "mt-0.5 text-muted-foreground", charger.address);
  info.append(title, address);

  const meta = makeEl("div", "flex items-center justify-between gap-2 text-[11px] text-muted-foreground");
  const plug = makeEl("span", "", PLUG_LABELS[charger.plug_type]);
  const status = makeEl(
    "span",
    charger.is_busy_now ? "font-medium text-amber-600" : "font-medium text-emerald-600",
    charger.is_busy_now ? "In use right now" : "Available now",
  );
  meta.append(plug, status);

  const bookLink = makeEl(
    "a",
    "cs-popup-cta inline-flex h-8 w-full items-center justify-center rounded-full bg-primary px-3 text-xs font-medium text-primary-foreground transition-all hover:brightness-105",
    "Book Slot",
  );
  bookLink.href = `/chargers/${charger.id}`;
  bookLink.addEventListener("click", (event) => {
    event.preventDefault();
    onBook(charger.id);
  });

  root.append(header, info, meta, bookLink);
  return root;
}

function publicMarkerIcon(charger: PublicCharger): DivIcon {
  if (charger.pricing_type === "free") return MARKER_ICONS.publicFree;
  if (charger.pricing_type === "paid") return MARKER_ICONS.publicPaid;
  return MARKER_ICONS.publicUnknown;
}

function publicPricingLabel(charger: PublicCharger): string {
  if (charger.pricing_type === "free") return "Public · Free";
  if (charger.pricing_type === "paid") return "Public · Paid";
  return "Public · Pricing unknown";
}

function publicPricingBadgeClass(charger: PublicCharger): string {
  if (charger.pricing_type === "free") {
    return "bg-[#0071e3]/10 text-[#0071e3] dark:bg-[#0a84ff]/20 dark:text-[#60a5fa]";
  }
  if (charger.pricing_type === "paid") {
    return "bg-[#5856d6]/[0.12] text-[#4c4ac4] dark:bg-[#5856d6]/25 dark:text-[#a5b4fc]";
  }
  return "bg-secondary text-muted-foreground";
}

function createPublicPopupNode(charger: PublicCharger): HTMLElement {
  const root = makeEl("div", "space-y-1.5 text-xs");
  const badge = makeEl(
    "span",
    cn("inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold", publicPricingBadgeClass(charger)),
    publicPricingLabel(charger),
  );
  const title = makeEl("p", "text-sm font-semibold leading-snug text-foreground", charger.title);
  const address = makeEl(
    "p",
    "text-muted-foreground",
    charger.address || charger.town || "Address unavailable",
  );
  root.append(badge, title, address);

  if (charger.usage_cost) {
    root.append(makeEl("p", "font-medium text-foreground", charger.usage_cost));
  }

  if (charger.connections.length > 0) {
    const chips = makeEl("div", "flex flex-wrap gap-1 pt-0.5");
    for (const conn of charger.connections.slice(0, 4)) {
      chips.append(
        makeEl("span", "rounded-md bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground", conn),
      );
    }
    root.append(chips);
  }

  return root;
}

function ChargerThumbnail({ charger }: { charger: PrivateCharger }) {
  const [failed, setFailed] = useState(false);
  const safeSrc = isSafeImageUrl(charger.photo_url) ? charger.photo_url.trim() : "";

  if (safeSrc && !failed) {
    return (
      <img
        src={safeSrc}
        alt={charger.title}
        loading="lazy"
        onError={() => setFailed(true)}
        className="h-44 w-full object-cover transition-transform duration-500 ease-apple group-hover:scale-[1.03]"
      />
    );
  }

  return (
    <div className="flex h-44 w-full items-center justify-center bg-gradient-to-br from-emerald-500/[0.12] via-secondary to-primary/10 text-emerald-600 dark:text-emerald-400">
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-background/80 shadow-apple-sm backdrop-blur-sm">
        <PlugZap className="h-7 w-7" strokeWidth={1.75} aria-hidden="true" />
      </div>
    </div>
  );
}

export default function ChargerMap() {
  const navigate = useNavigate();

  const [privateChargers, setPrivateChargers] = useState<PrivateCharger[]>([]);
  const [publicChargers, setPublicChargers] = useState<PublicCharger[]>([]);
  const [publicError, setPublicError] = useState(false);

  const [pricing, setPricing] = useState<PricingFilter>("all");
  const [plug, setPlug] = useState<PlugFilter>("all");
  const [activeCity, setActiveCity] = useState<string>(INDIA_CENTER.label);
  const [view, setView] = useState({
    lat: INDIA_CENTER.lat,
    lng: INDIA_CENTER.lng,
    zoom: INDIA_CENTER.zoom,
  });

  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [geoStatus, setGeoStatus] = useState<string | null>(null);
  const [isLocating, setIsLocating] = useState(false);

  const mapSectionRef = useRef<HTMLDivElement | null>(null);
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<LeafletMap | null>(null);
  const markersLayerRef = useRef<LayerGroup | null>(null);
  const debounceRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const lastQueryRef = useRef<string | null>(null);
  const moveEndHandlerRef = useRef<(lat: number, lng: number, zoom: number) => void>(() => {});

  const fetchChargers = useCallback(
    async (
      lat: number,
      lng: number,
      zoom: number,
      nextPricing: PricingFilter,
      nextPlug: PlugFilter,
      force = false,
    ) => {
      const isNationwide = zoom <= INDIA_CENTER.zoom;
      const query = buildChargersQuery({
        lat: isNationwide ? null : lat,
        lng: isNationwide ? null : lng,
        distanceKm: isNationwide ? undefined : distanceKmForZoom(zoom),
        plug: nextPlug,
        pricing: nextPricing,
      });

      if (!force && query === lastQueryRef.current) {
        return;
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        setIsLoading(true);
        setErrorMessage(null);
        const data = await apiFetch<ChargersApiResponse>(`/api/chargers/${query}`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        lastQueryRef.current = query;
        setPrivateChargers(data.private);
        setPublicChargers(data.public);
        setPublicError(Boolean(data.public_error));
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
        lastQueryRef.current = null;
        setErrorMessage(
          err instanceof ApiError ? err.message : "Unable to load chargers right now.",
        );
      } finally {
        if (!controller.signal.aborted) {
          setIsLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    moveEndHandlerRef.current = (lat: number, lng: number, zoom: number) => {
      setView((prev) => {
        const deltaLat = Math.abs(prev.lat - lat);
        const deltaLng = Math.abs(prev.lng - lng);
        if (deltaLat < 0.004 && deltaLng < 0.004 && prev.zoom === zoom) {
          return prev;
        }
        return { lat, lng, zoom };
      });

      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current);
      }
      debounceRef.current = window.setTimeout(() => {
        void fetchChargers(lat, lng, zoom, pricing, plug);
      }, 380);
    };
  }, [fetchChargers, plug, pricing]);

  // Mount Leaflet directly (react-leaflet@5 relies on React 19's use() hook).
  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container) return;

    const map = L.map(container, {
      center: [INDIA_CENTER.lat, INDIA_CENTER.lng],
      zoom: INDIA_CENTER.zoom,
      scrollWheelZoom: true,
    });

    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
      maxZoom: 19,
    }).addTo(map);

    const markersLayer = L.layerGroup().addTo(map);
    mapInstanceRef.current = map;
    markersLayerRef.current = markersLayer;

    const handleMoveEnd = () => {
      const center = map.getCenter();
      moveEndHandlerRef.current(center.lat, center.lng, map.getZoom());
    };
    map.on("moveend", handleMoveEnd);

    return () => {
      map.off("moveend", handleMoveEnd);
      map.remove();
      mapInstanceRef.current = null;
      markersLayerRef.current = null;
    };
  }, []);

  // Initial load on mount
  useEffect(() => {
    void fetchChargers(view.lat, view.lng, view.zoom, pricing, plug, true);
    return () => {
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current);
      }
      abortRef.current?.abort();
    };
    // Initial fetch runs once; subsequent updates come from filter changes and map moveend.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync markers safely via DOM nodes
  useEffect(() => {
    const layer = markersLayerRef.current;
    if (!layer) return;
    layer.clearLayers();

    for (const charger of privateChargers) {
      if (
        charger.lat == null ||
        charger.lng == null ||
        !Number.isFinite(charger.lat) ||
        !Number.isFinite(charger.lng)
      ) {
        continue;
      }
      const marker = L.marker([charger.lat, charger.lng], {
        icon: charger.is_busy_now ? MARKER_ICONS.privateBusy : MARKER_ICONS.privateAvailable,
        zIndexOffset: 200,
      });
      marker.bindPopup(
        createPrivatePopupNode(charger, (id) => navigate(`/chargers/${id}`)),
      );
      layer.addLayer(marker);
    }

    for (const charger of publicChargers) {
      if (!Number.isFinite(charger.lat) || !Number.isFinite(charger.lng) || !charger.title) {
        continue;
      }
      const marker = L.marker([charger.lat, charger.lng], {
        icon: publicMarkerIcon(charger),
      });
      marker.bindPopup(createPublicPopupNode(charger));
      layer.addLayer(marker);
    }
  }, [privateChargers, publicChargers, navigate]);

  const handlePricingChange = (next: PricingFilter) => {
    setPricing(next);
    void fetchChargers(view.lat, view.lng, view.zoom, next, plug, true);
  };

  const handlePlugChange = (next: PlugFilter) => {
    setPlug(next);
    void fetchChargers(view.lat, view.lng, view.zoom, pricing, next, true);
  };

  const flyToLocation = (lat: number, lng: number, zoom: number, label = "") => {
    setActiveCity(label);
    setGeoStatus(null);
    setView({ lat, lng, zoom });
    mapInstanceRef.current?.flyTo([lat, lng], zoom, { duration: 0.85 });
  };

  const handleLocateMe = () => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGeoStatus("Location services aren't available in this browser.");
      return;
    }
    setIsLocating(true);
    setGeoStatus(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setIsLocating(false);
        flyToLocation(pos.coords.latitude, pos.coords.longitude, 13, "");
      },
      () => {
        setIsLocating(false);
        setGeoStatus("Could not access your location. Pick a city below instead.");
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 },
    );
  };

  const statusText = isLoading
    ? "Updating stations..."
    : errorMessage
      ? errorMessage
      : `${privateChargers.length} private · ${publicChargers.length} public`;

  return (
    <section aria-label="EV charger explorer" className="space-y-6">
      {/* Controls */}
      <div
        ref={mapSectionRef}
        className="flex flex-col gap-4 rounded-3xl surface-hairline bg-card/80 p-4 shadow-apple-sm backdrop-blur-xl sm:p-5"
      >
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={handleLocateMe}
              disabled={isLocating}
              className="inline-flex h-8 items-center gap-1.5 rounded-full bg-primary px-3.5 text-xs font-medium text-primary-foreground shadow-sm transition-all duration-200 ease-apple hover:brightness-105 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-60"
            >
              {isLocating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              Use my location
            </button>
            <span className="mx-1 hidden h-4 w-px bg-border sm:inline-block" aria-hidden="true" />
            {CITY_PRESETS.map((city) => {
              const active = activeCity === city.label;
              return (
                <button
                  key={city.label}
                  type="button"
                  onClick={() => flyToLocation(city.lat, city.lng, city.zoom, city.label)}
                  className={cn(
                    "h-8 rounded-full px-3 text-xs font-medium transition-all duration-200 ease-apple focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
                    active
                      ? "bg-foreground text-background shadow-sm"
                      : "bg-secondary/80 text-muted-foreground hover:bg-secondary hover:text-foreground",
                  )}
                >
                  {city.label}
                </button>
              );
            })}
          </div>
        </div>

        {geoStatus && (
          <p role="status" className="text-xs font-medium text-muted-foreground">
            {geoStatus}
          </p>
        )}

        <div className="flex flex-col gap-3 border-t border-black/[0.06] pt-3.5 dark:border-white/[0.08] md:flex-row md:items-center md:justify-between">
          <div
            role="group"
            aria-label="Filter chargers by type and pricing"
            className="inline-flex flex-wrap items-center gap-1 rounded-2xl bg-secondary p-1 sm:rounded-full"
          >
            {PRICING_OPTIONS.map((option) => {
              const active = pricing === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handlePricingChange(option.value)}
                  className={cn(
                    "rounded-full px-3.5 py-1.5 text-xs font-medium transition-all duration-200 ease-apple focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    active
                      ? "bg-card text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {option.label}
                </button>
              );
            })}
          </div>

          <div
            role="group"
            aria-label="Filter chargers by connector type"
            className="flex flex-wrap items-center gap-1.5"
          >
            {PLUG_OPTIONS.map((option) => {
              const active = plug === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handlePlugChange(option.value)}
                  className={cn(
                    "h-8 rounded-full border px-3 text-xs font-medium transition-all duration-200 ease-apple focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    active
                      ? "border-primary bg-primary/10 text-primary dark:bg-primary/20"
                      : "border-transparent bg-secondary/70 text-muted-foreground hover:bg-secondary hover:text-foreground",
                  )}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Non-blocking public API banner */}
      {publicError && (
        <div
          role="status"
          className="flex animate-fade-up items-start gap-2.5 rounded-2xl border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-200"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <p>
            Public charger data is temporarily unavailable. Verified private bookable chargers are
            still shown below.
          </p>
        </div>
      )}

      {/* Map canvas */}
      <div className="relative overflow-hidden rounded-3xl surface-hairline bg-card shadow-apple">
        <div className="pointer-events-none absolute left-4 top-4 z-[400] flex max-w-[calc(100%-2rem)] items-center gap-2 rounded-full surface-hairline bg-background/85 px-3.5 py-1.5 text-xs font-medium text-foreground shadow-apple-sm backdrop-blur-md">
          {isLoading && <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />}
          <span className="tabular-nums">{statusText}</span>
        </div>

        <div className="pointer-events-none absolute bottom-4 left-4 z-[400] hidden items-center gap-3 rounded-full surface-hairline bg-background/85 px-3.5 py-1.5 text-[11px] font-medium text-muted-foreground shadow-apple-sm backdrop-blur-md sm:flex">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#10b981]" />
            Private
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#f59e0b]" />
            In use
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#0071e3]" />
            Public free
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#5856d6]" />
            Public paid
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#8e8e93]" />
            Unknown
          </span>
        </div>

        <div
          ref={mapContainerRef}
          aria-label="Interactive map of EV charging stations"
          className="h-[60vh] min-h-[420px] max-h-[640px] w-full"
        />
      </div>

      {/* Private bookable chargers showcase */}
      {pricing !== "free" && pricing !== "paid" && (
        <div className="space-y-5 pt-4">
          <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-end">
            <div>
              <h2 className="text-2xl font-semibold tracking-display text-foreground">
                Bookable private chargers
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Reserve verified host stations by the hour with instant slot confirmation.
              </p>
            </div>
            <span className="text-xs font-medium tabular-nums text-muted-foreground">
              {privateChargers.length} {privateChargers.length === 1 ? "station" : "stations"}
            </span>
          </div>

          {isLoading && privateChargers.length === 0 ? (
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  aria-hidden="true"
                  className="h-80 animate-pulse rounded-3xl surface-hairline bg-card"
                />
              ))}
            </div>
          ) : privateChargers.length === 0 ? (
            <div className="rounded-3xl surface-hairline bg-card p-10 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-secondary text-muted-foreground">
                <PlugZap className="h-6 w-6" aria-hidden="true" />
              </div>
              <p className="mt-4 text-base font-medium text-foreground">
                No private chargers match your filters
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                Try switching connector types or explore another city on the map.
              </p>
            </div>
          ) : (
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {privateChargers.map((charger, index) => (
                <article
                  key={charger.id}
                  style={{ animationDelay: `${Math.min(index * 55, 280)}ms` }}
                  className="group flex animate-fade-up flex-col overflow-hidden rounded-3xl surface-hairline bg-card shadow-apple-sm transition-all duration-300 ease-apple hover:-translate-y-0.5 hover:shadow-apple"
                >
                  <div className="relative overflow-hidden">
                    <ChargerThumbnail charger={charger} />
                    <span
                      className={cn(
                        "absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium shadow-sm backdrop-blur-md",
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
                      {charger.is_busy_now ? "In use" : "Available"}
                    </span>
                  </div>

                  <div className="flex flex-1 flex-col p-5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <h3 className="truncate text-base font-semibold tracking-tight text-foreground">
                          {charger.title}
                        </h3>
                        <p className="mt-1 flex items-center gap-1 truncate text-xs text-muted-foreground">
                          <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span className="truncate">{charger.address}</span>
                        </p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="text-base font-semibold tabular-nums text-foreground">
                          {formatInr(charger.price_per_hour)}
                        </p>
                        <p className="text-[11px] text-muted-foreground">per hour</p>
                      </div>
                    </div>

                    <div className="mt-4 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="rounded-full bg-secondary px-2.5 py-1 font-medium text-foreground">
                        {PLUG_LABELS[charger.plug_type]}
                      </span>
                      <span className="inline-flex items-center gap-1 font-medium tabular-nums">
                        <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" aria-hidden="true" />
                        {charger.rating > 0 ? charger.rating.toFixed(1) : "New"}
                      </span>
                    </div>

                    <div className="mt-5 flex items-center gap-2 pt-1">
                      <Link
                        to={`/chargers/${charger.id}`}
                        className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-full bg-primary px-4 text-sm font-medium text-primary-foreground shadow-sm transition-all duration-200 ease-apple hover:brightness-105 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                      >
                        Book Slot
                        <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                      </Link>
                      {charger.lat != null && charger.lng != null && (
                        <button
                          type="button"
                          aria-label={`Locate ${charger.title} on map`}
                          onClick={() => {
                            flyToLocation(charger.lat as number, charger.lng as number, 14, "");
                            mapSectionRef.current?.scrollIntoView({
                              behavior: "smooth",
                              block: "start",
                            });
                          }}
                          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-black/[0.08] bg-background text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-white/[0.12]"
                        >
                          <MapPin className="h-4 w-4" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
