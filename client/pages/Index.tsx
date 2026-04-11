import ChargerMap from "@/components/ChargerMap";
import { ModeToggle } from "@/components/ui/mode-toggle";

export default function Index() {
  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-900">
      <header className="border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-6 py-8 md:flex-row md:items-center md:justify-between">
          <div>
            <p className="text-sm font-semibold uppercase tracking-[0.2em] text-slate-500 dark:text-slate-400">
              EV ChargeShare
            </p>
            <h1 className="mt-2 text-3xl font-semibold text-slate-900 dark:text-slate-100">
              Find nearby chargers across India
            </h1>
            <p className="mt-3 max-w-2xl text-sm text-slate-600 dark:text-slate-300">
              Explore public EV charging locations powered by Open Charge Map.
              Zoom in to discover stations and tap markers for details.
            </p>
          </div>
          <div className="flex items-center gap-4">
            <div className="rounded-2xl border border-slate-200 bg-slate-50 px-5 py-4 text-sm text-slate-600 shadow-sm dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
              <p className="font-semibold text-slate-700 dark:text-slate-200">Tips</p>
              <ul className="mt-2 list-disc space-y-1 pl-4">
                <li>Use the scroll wheel to zoom into a city.</li>
                <li>Tap a marker to view charger details.</li>
                <li>Data refreshes from the server API.</li>
              </ul>
            </div>
            <ModeToggle />
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl px-6 py-10">
        <ChargerMap />
        <div className="mt-8 grid gap-6 md:grid-cols-3">
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-700 dark:bg-slate-800">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Faster discovery
            </h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
              Pulls charger data from the backend so you can add caching,
              filtering, or API keys without exposing them in the browser.
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-700 dark:bg-slate-800">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Driver friendly
            </h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
              Pinpoint stations with clear markers, then enrich them with
              pricing or availability later.
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-700 dark:bg-slate-800">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Ready for growth
            </h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
              Add filters, user accounts, or bookings as the platform expands.
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}
