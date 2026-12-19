import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import {
  AlertCircle,
  ArrowLeft,
  Car,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  MailCheck,
  PlugZap,
  Zap,
} from "lucide-react";
import type { PublicSignupRole } from "@shared/api";
import { useAuth } from "@/hooks/use-auth";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";

type Step = "details" | "otp";

export default function Signup() {
  const { user, isLoading, signup, verifyOtp } = useAuth();
  const navigate = useNavigate();

  const [step, setStep] = useState<Step>("details");
  const [role, setRole] = useState<PublicSignupRole>("driver");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [otp, setOtp] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [notice, setNotice] = useState<string | null>(null);

  if (!isLoading && user && step === "details") {
    return <Navigate to={user.role === "host" ? "/host" : "/"} replace />;
  }

  const handleDetailsSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setFieldErrors({});
    setNotice(null);
    setSubmitting(true);

    try {
      await signup({
        name: name.trim(),
        email: email.trim(),
        password,
        role,
      });
      setOtp("");
      setStep("otp");
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        setFieldErrors(err.fields ?? {});
      } else {
        setError("Could not start signup right now. Please try again.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifySubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);

    try {
      const createdUser = await verifyOtp(email.trim(), otp.trim());
      navigate(createdUser.role === "host" ? "/host" : "/", { replace: true });
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Verification failed. Please check the code and try again.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleResend = async () => {
    setError(null);
    setNotice(null);
    setResending(true);

    try {
      await signup({
        name: name.trim(),
        email: email.trim(),
        password,
        role,
      });
      setNotice("A fresh verification code has been sent to your email.");
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Unable to resend the code right now. Please try again.",
      );
    } finally {
      setResending(false);
    }
  };

  const fieldError = (key: string) => fieldErrors[key]?.[0] ?? null;

  return (
    <main className="flex min-h-[calc(100vh-3.5rem)] items-center justify-center px-4 py-12 sm:px-6">
      <div className="w-full max-w-md animate-fade-up rounded-3xl surface-hairline bg-card p-8 shadow-apple sm:p-10">
        {step === "details" ? (
          <>
            <div className="flex flex-col items-center text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#10b981] text-white shadow-sm">
                <Zap className="h-6 w-6" strokeWidth={2.2} aria-hidden="true" />
              </div>
              <h1 className="mt-5 text-2xl font-semibold tracking-display text-foreground sm:text-[28px]">
                Create your account
              </h1>
              <p className="mt-2 text-sm text-muted-foreground">
                Join as a driver or list your private charger.
              </p>
            </div>

            <form
              onSubmit={(e) => void handleDetailsSubmit(e)}
              className="mt-7 space-y-5"
              noValidate
            >
              <div>
                <span className="block text-sm font-medium text-foreground">
                  Account type
                </span>
                <div
                  role="group"
                  aria-label="Account role"
                  className="mt-2 grid grid-cols-2 gap-1 rounded-2xl bg-secondary p-1"
                >
                  {(
                    [
                      { value: "driver", label: "Driver", icon: Car },
                      { value: "host", label: "Host", icon: PlugZap },
                    ] as const
                  ).map(({ value, label, icon: Icon }) => {
                    const selected = role === value;
                    return (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setRole(value)}
                        className={cn(
                          "flex h-10 items-center justify-center gap-2 rounded-xl text-sm font-medium transition-all ease-apple focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          selected
                            ? "bg-card text-foreground shadow-apple-sm"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <Icon className="h-4 w-4" aria-hidden="true" />
                        {label}
                      </button>
                    );
                  })}
                </div>
                {role === "host" && (
                  <p className="mt-2 text-xs text-muted-foreground">
                    Host accounts and chargers are reviewed before appearing on the public map.
                  </p>
                )}
              </div>

              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-2xl border border-destructive/25 bg-destructive/10 px-4 py-3 text-sm text-destructive"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}

              <div className="space-y-1.5">
                <label
                  htmlFor="signup-name"
                  className="block text-sm font-medium text-foreground"
                >
                  Full name
                </label>
                <input
                  id="signup-name"
                  name="name"
                  type="text"
                  autoComplete="name"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Aarav Sharma"
                  aria-invalid={Boolean(fieldError("name"))}
                  className="h-11 w-full rounded-xl border border-input bg-background px-3.5 text-sm text-foreground placeholder:text-muted-foreground/70 transition-all ease-apple focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
                {fieldError("name") && (
                  <p className="text-xs text-destructive">{fieldError("name")}</p>
                )}
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="signup-email"
                  className="block text-sm font-medium text-foreground"
                >
                  Email
                </label>
                <input
                  id="signup-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  aria-invalid={Boolean(fieldError("email"))}
                  className="h-11 w-full rounded-xl border border-input bg-background px-3.5 text-sm text-foreground placeholder:text-muted-foreground/70 transition-all ease-apple focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
                {fieldError("email") && (
                  <p className="text-xs text-destructive">{fieldError("email")}</p>
                )}
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="signup-password"
                  className="block text-sm font-medium text-foreground"
                >
                  Password
                </label>
                <div className="relative">
                  <input
                    id="signup-password"
                    name="password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="At least 8 characters"
                    aria-invalid={Boolean(fieldError("password"))}
                    className="h-11 w-full rounded-xl border border-input bg-background pl-3.5 pr-11 text-sm text-foreground placeholder:text-muted-foreground/70 transition-all ease-apple focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                {fieldError("password") ? (
                  <p className="text-xs text-destructive">{fieldError("password")}</p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Use at least 8 characters and avoid common passwords.
                  </p>
                )}
              </div>

              <button
                type="submit"
                disabled={submitting || !name.trim() || !email.trim() || !password}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-full bg-primary text-sm font-medium text-primary-foreground shadow-sm transition-all ease-apple hover:brightness-105 active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-55"
              >
                {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {submitting ? "Sending verification code..." : "Continue"}
              </button>
            </form>

            <p className="mt-7 text-center text-sm text-muted-foreground">
              Already have an account?{" "}
              <Link
                to="/login"
                className="font-medium text-primary transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:underline"
              >
                Sign in
              </Link>
            </p>
          </>
        ) : (
          <div className="animate-scale-in">
            <div className="flex flex-col items-center text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                <MailCheck className="h-6 w-6" strokeWidth={2} aria-hidden="true" />
              </div>
              <h1 className="mt-5 text-2xl font-semibold tracking-display text-foreground sm:text-[28px]">
                Check your email
              </h1>
              <p className="mt-2 text-sm text-muted-foreground">
                Enter the 6-digit code sent to{" "}
                <span className="font-medium text-foreground">{email.trim()}</span>.
              </p>
            </div>

            <form
              onSubmit={(e) => void handleVerifySubmit(e)}
              className="mt-7 space-y-5"
              noValidate
            >
              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-2xl border border-destructive/25 bg-destructive/10 px-4 py-3 text-sm text-destructive"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}

              {notice && (
                <div
                  role="status"
                  className="flex items-start gap-2.5 rounded-2xl border border-[#10b981]/30 bg-[#10b981]/10 px-4 py-3 text-sm text-[#059669] dark:text-[#34d399]"
                >
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{notice}</span>
                </div>
              )}

              <div className="space-y-1.5">
                <label
                  htmlFor="signup-otp"
                  className="block text-center text-sm font-medium text-foreground"
                >
                  Verification code
                </label>
                <input
                  id="signup-otp"
                  name="otp"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  required
                  value={otp}
                  onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  placeholder="000000"
                  className="h-14 w-full rounded-2xl border border-input bg-background px-4 text-center text-2xl font-semibold tracking-[0.35em] text-foreground tabular-nums placeholder:text-muted-foreground/40 transition-all ease-apple focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
              </div>

              <button
                type="submit"
                disabled={submitting || otp.trim().length < 6}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-full bg-primary text-sm font-medium text-primary-foreground shadow-sm transition-all ease-apple hover:brightness-105 active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-55"
              >
                {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {submitting ? "Verifying..." : "Verify and continue"}
              </button>
            </form>

            <div className="mt-6 flex items-center justify-between text-sm">
              <button
                type="button"
                onClick={() => {
                  setStep("details");
                  setError(null);
                  setNotice(null);
                }}
                className="inline-flex items-center gap-1.5 font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:underline"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                Edit details
              </button>

              <button
                type="button"
                disabled={resending}
                onClick={() => void handleResend()}
                className="font-medium text-primary transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:underline disabled:opacity-50"
              >
                {resending ? "Sending..." : "Resend code"}
              </button>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
