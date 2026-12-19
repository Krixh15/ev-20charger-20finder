import { useEffect, useState } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import {
  CalendarClock,
  ChevronDown,
  LayoutDashboard,
  LogOut,
  Menu,
  Wallet,
  X,
  Zap,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { ModeToggle } from "@/components/ui/mode-toggle";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";

const ROLE_LABELS = {
  driver: "Driver",
  host: "Host",
  admin: "Admin",
} as const;

export function Navbar() {
  const { user, isLoading, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);

  useEffect(() => {
    setMobileOpen(false);
    setLogoutError(null);
  }, [location.pathname]);

  const handleLogout = async () => {
    setIsLoggingOut(true);
    setLogoutError(null);
    try {
      await logout();
      navigate("/");
    } catch (err) {
      setLogoutError(err instanceof ApiError ? err.message : "Could not sign out. Please try again.");
    } finally {
      setIsLoggingOut(false);
    }
  };

  const navLinkClass = ({ isActive }: { isActive: boolean }) =>
    cn(
      "rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors ease-apple focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
      isActive
        ? "bg-foreground/[0.06] text-foreground dark:bg-white/[0.12]"
        : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground dark:hover:bg-white/[0.08]",
    );

  const mobileLinkClass = ({ isActive }: { isActive: boolean }) =>
    cn(
      "flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-sm font-medium transition-colors ease-apple",
      isActive
        ? "bg-foreground/[0.06] text-foreground dark:bg-white/[0.12]"
        : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
    );

  const displayName = user ? user.name || user.email.split("@")[0] : "";
  const isHost = user?.role === "host";

  return (
    <header className="sticky top-0 z-50 border-b border-black/[0.06] bg-background/80 backdrop-blur-xl transition-colors dark:border-white/[0.1]">
      <div className="mx-auto flex h-14 w-full max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
        <div className="flex items-center gap-6">
          <Link
            to="/"
            className="flex items-center gap-2 rounded-full py-1 pr-2 text-foreground transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#10b981] text-white shadow-sm">
              <Zap className="h-4 w-4" strokeWidth={2.4} aria-hidden="true" />
            </span>
            <span className="text-[15px] font-semibold tracking-tight">ChargeShare</span>
          </Link>

          <nav aria-label="Main navigation" className="hidden items-center gap-1 md:flex">
            <NavLink to="/" end className={navLinkClass}>
              Explore
            </NavLink>
            {user && (
              <NavLink to="/bookings" className={navLinkClass}>
                Bookings
              </NavLink>
            )}
            {isHost && (
              <>
                <NavLink to="/host" end className={navLinkClass}>
                  Host Dashboard
                </NavLink>
                <NavLink to="/host/wallet" className={navLinkClass}>
                  Wallet
                </NavLink>
              </>
            )}
          </nav>
        </div>

        <div className="flex items-center gap-2">
          <div className="hidden items-center gap-2 md:flex">
            {isLoading ? (
              <div
                aria-hidden="true"
                className="h-8 w-24 animate-pulse rounded-full bg-secondary"
              />
            ) : user ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="inline-flex h-9 items-center gap-2 rounded-full border border-black/[0.08] bg-card px-3 text-sm font-medium text-foreground shadow-sm transition-all ease-apple hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 dark:border-white/[0.12]"
                  >
                    <span className="max-w-[140px] truncate">{displayName}</span>
                    <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                      {ROLE_LABELS[user.role]}
                    </span>
                    <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  className="w-56 rounded-2xl border-black/[0.08] p-1.5 shadow-apple dark:border-white/[0.12]"
                >
                  <DropdownMenuLabel className="px-2.5 py-2">
                    <p className="truncate text-sm font-semibold text-foreground">{displayName}</p>
                    <p className="truncate text-xs font-normal text-muted-foreground">
                      {user.email}
                    </p>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem asChild className="cursor-pointer rounded-xl px-2.5 py-2">
                    <Link to="/bookings" className="flex items-center gap-2">
                      <CalendarClock className="h-4 w-4 text-muted-foreground" />
                      My Bookings
                    </Link>
                  </DropdownMenuItem>
                  {isHost && (
                    <>
                      <DropdownMenuItem asChild className="cursor-pointer rounded-xl px-2.5 py-2">
                        <Link to="/host" className="flex items-center gap-2">
                          <LayoutDashboard className="h-4 w-4 text-muted-foreground" />
                          Host Dashboard
                        </Link>
                      </DropdownMenuItem>
                      <DropdownMenuItem asChild className="cursor-pointer rounded-xl px-2.5 py-2">
                        <Link to="/host/wallet" className="flex items-center gap-2">
                          <Wallet className="h-4 w-4 text-muted-foreground" />
                          Wallet &amp; Payouts
                        </Link>
                      </DropdownMenuItem>
                    </>
                  )}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    disabled={isLoggingOut}
                    onSelect={(e) => {
                      e.preventDefault();
                      void handleLogout();
                    }}
                    className="cursor-pointer rounded-xl px-2.5 py-2 text-destructive focus:text-destructive"
                  >
                    <LogOut className="mr-2 h-4 w-4" />
                    {isLoggingOut ? "Signing out..." : "Sign out"}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <>
                <Link
                  to="/login"
                  className="rounded-full px-3.5 py-1.5 text-sm font-medium text-muted-foreground transition-colors ease-apple hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  Log in
                </Link>
                <Link
                  to="/signup"
                  className="inline-flex h-8 items-center rounded-full bg-primary px-4 text-sm font-medium text-primary-foreground shadow-sm transition-all ease-apple hover:brightness-105 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  Sign up
                </Link>
              </>
            )}
          </div>

          <ModeToggle />

          <button
            type="button"
            aria-label={mobileOpen ? "Close navigation menu" : "Open navigation menu"}
            aria-expanded={mobileOpen}
            onClick={() => setMobileOpen((open) => !open)}
            className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-black/[0.08] bg-card text-foreground transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 dark:border-white/[0.12] md:hidden"
          >
            {mobileOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {logoutError && (
        <div
          role="alert"
          className="border-t border-destructive/20 bg-destructive/10 px-4 py-2 text-center text-xs font-medium text-destructive"
        >
          {logoutError}
        </div>
      )}

      {mobileOpen && (
        <div className="animate-fade-up border-t border-black/[0.06] bg-background/95 px-4 pb-4 pt-2 backdrop-blur-xl dark:border-white/[0.1] md:hidden">
          <nav aria-label="Mobile navigation" className="flex flex-col gap-1">
            <NavLink to="/" end className={mobileLinkClass}>
              Explore
            </NavLink>
            {user && (
              <NavLink to="/bookings" className={mobileLinkClass}>
                <CalendarClock className="h-4 w-4" />
                Bookings
              </NavLink>
            )}
            {isHost && (
              <>
                <NavLink to="/host" end className={mobileLinkClass}>
                  <LayoutDashboard className="h-4 w-4" />
                  Host Dashboard
                </NavLink>
                <NavLink to="/host/wallet" className={mobileLinkClass}>
                  <Wallet className="h-4 w-4" />
                  Wallet
                </NavLink>
              </>
            )}
          </nav>

          <div className="mt-3 border-t border-black/[0.06] pt-3 dark:border-white/[0.1]">
            {isLoading ? (
              <div className="h-9 animate-pulse rounded-xl bg-secondary" />
            ) : user ? (
              <div className="flex flex-col gap-2">
                <div className="px-3.5 py-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-semibold text-foreground">
                      {displayName}
                    </span>
                    <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                      {ROLE_LABELS[user.role]}
                    </span>
                  </div>
                  <p className="truncate text-xs text-muted-foreground">{user.email}</p>
                </div>
                <button
                  type="button"
                  disabled={isLoggingOut}
                  onClick={() => void handleLogout()}
                  className="flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-60"
                >
                  <LogOut className="h-4 w-4" />
                  {isLoggingOut ? "Signing out..." : "Sign out"}
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <Link
                  to="/login"
                  className="flex h-10 items-center justify-center rounded-full border border-black/[0.1] bg-card text-sm font-medium text-foreground transition-colors hover:bg-secondary dark:border-white/[0.14]"
                >
                  Log in
                </Link>
                <Link
                  to="/signup"
                  className="flex h-10 items-center justify-center rounded-full bg-primary text-sm font-medium text-primary-foreground transition-all hover:brightness-105"
                >
                  Sign up
                </Link>
              </div>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
