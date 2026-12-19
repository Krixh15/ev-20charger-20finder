import { CalendarClock, MapPin, ShieldCheck } from "lucide-react";
import ChargerMap from "@/components/ChargerMap";

const HIGHLIGHTS = [
  {
    icon: MapPin,
    title: "Unified station map",
    description:
      "See public charging networks alongside verified private host stations in a single live view.",
  },
  {
    icon: CalendarClock,
    title: "Hourly slot booking",
    description:
      "Pick a date and exact time window, view busy slots live, and reserve without waiting in line.",
  },
  {
    icon: ShieldCheck,
    title: "Protected checkout",
    description:
      "Pay securely via Razorpay with instant confirmation and free cancellation up to 1 hour before start.",
  },
];

export default function Index() {
  return (
    <main className="mx-auto w-full max-w-6xl px-4 pb-20 pt-10 sm:px-6 sm:pt-14">
      <section className="mx-auto max-w-2xl animate-fade-up text-center">
        <h1 className="text-4xl font-semibold tracking-display text-foreground sm:text-5xl sm:leading-[1.08]">
          Charge anywhere across India.
        </h1>
        <p className="mt-4 text-base text-muted-foreground sm:text-lg">
          Explore public chargers and book private host stations by the hour with transparent INR
          pricing.
        </p>
      </section>

      <div className="mt-10 animate-fade-up" style={{ animationDelay: "80ms" }}>
        <ChargerMap />
      </div>

      <section
        aria-label="Platform highlights"
        className="mt-16 grid gap-5 sm:grid-cols-3"
      >
        {HIGHLIGHTS.map(({ icon: Icon, title, description }, index) => (
          <div
            key={title}
            style={{ animationDelay: `${140 + index * 60}ms` }}
            className="animate-fade-up rounded-3xl surface-hairline bg-card p-6 shadow-apple-sm transition-all duration-300 ease-apple hover:-translate-y-0.5 hover:shadow-apple"
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-secondary text-foreground">
              <Icon className="h-5 w-5" strokeWidth={1.8} aria-hidden="true" />
            </div>
            <h2 className="mt-4 text-base font-semibold tracking-tight text-foreground">{title}</h2>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{description}</p>
          </div>
        ))}
      </section>
    </main>
  );
}
