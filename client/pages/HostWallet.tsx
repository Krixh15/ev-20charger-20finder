import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router-dom";
import {
  AlertCircle,
  ArrowLeft,
  ArrowUpRight,
  CheckCircle2,
  Landmark,
  LayoutDashboard,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Wallet,
} from "lucide-react";
import type {
  HostWalletResponse,
  PayoutMethod,
  WalletSummary,
  WithdrawalItem,
  WithdrawalStatus,
} from "@shared/api";
import { useAuth } from "@/hooks/use-auth";
import { ApiError, apiFetch } from "@/lib/api";
import { formatInr } from "@/lib/booking";
import {
  canRequestWithdrawal,
  getWithdrawalAmountError,
  MIN_WITHDRAWAL_INR,
  parseInrToPaise,
} from "@/lib/wallet";
import { cn } from "@/lib/utils";

const WITHDRAWAL_STATUS_META: Record<WithdrawalStatus, { label: string; className: string }> = {
  pending: {
    label: "Pending",
    className: "bg-amber-500/[0.12] text-amber-800 dark:text-amber-200",
  },
  paid: {
    label: "Paid",
    className: "bg-emerald-500/[0.12] text-emerald-700 dark:text-emerald-300",
  },
  rejected: {
    label: "Rejected",
    className: "bg-destructive/10 text-destructive",
  },
};

function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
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

const DEFAULT_SUMMARY: WalletSummary = {
  pending_balance: "0.00",
  withdrawable_balance: "0.00",
  total_earned: "0.00",
  reserved_or_paid_out: "0.00",
};

export default function HostWallet() {
  const { user, isLoading: authLoading } = useAuth();

  const [summary, setSummary] = useState<WalletSummary>(DEFAULT_SUMMARY);
  const [withdrawals, setWithdrawals] = useState<WithdrawalItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [amount, setAmount] = useState("");
  const [payoutMethod, setPayoutMethod] = useState<PayoutMethod>("upi");
  const [payoutDestination, setPayoutDestination] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);

  const isHost = user?.role === "host";

  const loadWallet = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const data = await apiFetch<HostWalletResponse>("/api/host/wallet/");
      setSummary(data.summary);
      setWithdrawals(data.withdrawals);
    } catch (err) {
      setLoadError(
        err instanceof ApiError ? err.message : "Could not load your wallet right now.",
      );
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authLoading || !isHost) return;
    void loadWallet();
  }, [authLoading, isHost, loadWallet]);

  const withdrawablePaise = parseInrToPaise(summary.withdrawable_balance) ?? 0;
  const reservedPaise = parseInrToPaise(summary.reserved_or_paid_out) ?? 0;
  const canWithdrawAny = withdrawablePaise >= MIN_WITHDRAWAL_INR * 100;
  const amountError = getWithdrawalAmountError(amount, summary.withdrawable_balance);
  const isAmountValid = canRequestWithdrawal(amount, summary.withdrawable_balance);
  const canSubmit = isAmountValid && payoutDestination.trim().length > 0 && !submitting;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    setFormSuccess(null);

    const trimmedAmount = amount.trim();
    const trimmedDest = payoutDestination.trim();
    if (!canRequestWithdrawal(trimmedAmount, summary.withdrawable_balance)) {
      setFormError(
        getWithdrawalAmountError(trimmedAmount, summary.withdrawable_balance) ??
          `Enter an amount between ₹${MIN_WITHDRAWAL_INR}.00 and your withdrawable balance.`,
      );
      return;
    }
    if (!trimmedDest) {
      setFormError("Enter a payout destination.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiFetch<{ withdrawal: WithdrawalItem; summary: WalletSummary }>(
        "/api/host/wallet/withdraw/",
        {
          method: "POST",
          body: JSON.stringify({
            amount: trimmedAmount,
            payout_method: payoutMethod,
            payout_destination: trimmedDest,
          }),
        },
      );
      setSummary(res.summary);
      setWithdrawals((prev) => [res.withdrawal, ...prev]);
      setAmount("");
      setFormSuccess(
        `Withdrawal request #${res.withdrawal.id} for ${formatInr(res.withdrawal.amount)} submitted for payout review.`,
      );
    } catch (err) {
      setFormError(
        err instanceof ApiError ? err.message : "Could not submit withdrawal request.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (!authLoading && !user) {
    return <Navigate to="/login" state={{ from: "/host/wallet" }} replace />;
  }

  if (!authLoading && user && user.role !== "host") {
    return (
      <HostAccessNotice
        title="Host account required"
        description="Wallet balances and payout requests are available only to ChargeShare hosts."
      />
    );
  }

  return (
    <main className="mx-auto w-full max-w-5xl px-4 pb-20 pt-10 sm:px-6 sm:pt-12">
      <div className="flex animate-fade-up flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <h1 className="text-3xl font-semibold tracking-display text-foreground sm:text-4xl">
            Host Wallet
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Track upcoming earnings, withdrawable funds, and payout request status.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            to="/host"
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-black/[0.08] bg-card px-4 text-xs font-medium text-foreground shadow-sm transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-white/[0.12]"
          >
            <LayoutDashboard className="h-3.5 w-3.5" aria-hidden="true" />
            Host Dashboard
          </Link>
          <button
            type="button"
            onClick={() => void loadWallet()}
            disabled={isLoading || authLoading}
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-black/[0.08] bg-card px-3.5 text-xs font-medium text-foreground shadow-sm transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 dark:border-white/[0.12]"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", isLoading && "animate-spin")} aria-hidden="true" />
            Refresh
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
              Your account is awaiting review. Draft chargers stay hidden from drivers until an
              admin approves your account and charger, so earnings begin after approval.
            </p>
          </div>
        </div>
      )}

      {loadError && (
        <div
          role="alert"
          className="mt-6 flex animate-fade-up items-start gap-2.5 rounded-2xl border border-destructive/25 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{loadError}</span>
        </div>
      )}

      <section aria-label="Wallet balances" className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-3">
        {authLoading || isLoading ? (
          [0, 1, 2].map((i) => (
            <div
              key={i}
              aria-hidden="true"
              className="h-32 animate-pulse rounded-3xl surface-hairline bg-card"
            />
          ))
        ) : (
          <>
            <div className="rounded-3xl surface-hairline bg-card p-6 shadow-apple-sm">
              <p className="text-xs font-medium text-muted-foreground">Pending (upcoming slots)</p>
              <p className="mt-2.5 text-3xl font-semibold tabular-nums tracking-display text-foreground">
                {formatInr(summary.pending_balance)}
              </p>
              <p className="mt-2 text-xs text-muted-foreground">
                Confirmed bookings that have not finished yet.
              </p>
            </div>

            <div className="rounded-3xl border border-emerald-500/30 bg-emerald-500/[0.06] p-6 shadow-apple-sm dark:border-emerald-400/25 dark:bg-emerald-500/10">
              <p className="text-xs font-medium text-emerald-800 dark:text-emerald-200">
                Withdrawable Balance
              </p>
              <p className="mt-2.5 text-3xl font-semibold tabular-nums tracking-display text-foreground">
                {formatInr(summary.withdrawable_balance)}
              </p>
              <p className="mt-2 text-xs tabular-nums text-emerald-800/80 dark:text-emerald-200/80">
                {reservedPaise > 0
                  ? `${formatInr(summary.reserved_or_paid_out)} reserved or paid out`
                  : "Available for UPI or bank withdrawal."}
              </p>
            </div>

            <div className="rounded-3xl surface-hairline bg-card p-6 shadow-apple-sm">
              <p className="text-xs font-medium text-muted-foreground">Total Earned</p>
              <p className="mt-2.5 text-3xl font-semibold tabular-nums tracking-display text-foreground">
                {formatInr(summary.total_earned)}
              </p>
              <p className="mt-2 text-xs text-muted-foreground">
                Lifetime host earnings from completed sessions.
              </p>
            </div>
          </>
        )}
      </section>

      <section
        aria-labelledby="request-withdrawal-heading"
        className="mt-10 rounded-3xl surface-hairline bg-card p-6 shadow-apple-sm sm:p-8"
      >
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2
              id="request-withdrawal-heading"
              className="text-xl font-semibold tracking-display text-foreground"
            >
              Request Withdrawal
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Minimum payout is ₹{MIN_WITHDRAWAL_INR}.00. Requests are reviewed and processed via
              UPI or bank transfer.
            </p>
          </div>
          {!isLoading && (
            <span className="text-xs font-medium tabular-nums text-muted-foreground">
              Available:{" "}
              <span className="text-foreground">{formatInr(summary.withdrawable_balance)}</span>
            </span>
          )}
        </div>

        {formSuccess && (
          <div
            role="status"
            className="mt-5 flex animate-fade-up items-start gap-2.5 rounded-2xl border border-emerald-500/25 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-200"
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{formSuccess}</span>
          </div>
        )}

        {formError && (
          <div
            role="alert"
            className="mt-5 flex animate-fade-up items-start gap-2.5 rounded-2xl border border-destructive/25 bg-destructive/10 px-4 py-3 text-sm text-destructive"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{formError}</span>
          </div>
        )}

        {!isLoading && !canWithdrawAny && (
          <div className="mt-5 rounded-2xl border border-black/[0.06] bg-secondary/60 px-4 py-3 text-xs text-muted-foreground dark:border-white/[0.08]">
            You need at least{" "}
            <span className="font-semibold tabular-nums text-foreground">
              ₹{MIN_WITHDRAWAL_INR}.00
            </span>{" "}
            in withdrawable balance to request a payout. Completed sessions move from pending to
            withdrawable once their slot ends.
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} noValidate className="mt-6 space-y-5">
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="withdrawal-amount"
                  className="text-xs font-medium text-foreground"
                >
                  Amount (₹)
                </label>
                {canWithdrawAny && (
                  <button
                    type="button"
                    onClick={() => {
                      setAmount(summary.withdrawable_balance);
                      setFormError(null);
                    }}
                    className="rounded-full bg-secondary px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    Use max ({formatInr(summary.withdrawable_balance)})
                  </button>
                )}
              </div>
              <input
                id="withdrawal-amount"
                type="text"
                inputMode="decimal"
                disabled={!canWithdrawAny || isLoading}
                value={amount}
                onChange={(e) => {
                  setAmount(e.target.value);
                  setFormError(null);
                }}
                placeholder="100.00"
                className="h-11 w-full rounded-xl border border-input bg-background px-3.5 text-sm tabular-nums text-foreground placeholder:text-muted-foreground/70 transition-all ease-apple focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:opacity-60"
              />
              {amountError && <p className="text-xs text-destructive">{amountError}</p>}
            </div>

            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-foreground">Payout method</span>
              <div
                role="group"
                aria-label="Payout method"
                className="grid h-11 grid-cols-2 gap-1 rounded-xl bg-secondary p-1"
              >
                <button
                  type="button"
                  disabled={!canWithdrawAny || isLoading || submitting}
                  onClick={() => setPayoutMethod("upi")}
                  className={cn(
                    "inline-flex items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition-all ease-apple focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
                    payoutMethod === "upi"
                      ? "bg-card text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
                  UPI
                </button>
                <button
                  type="button"
                  disabled={!canWithdrawAny || isLoading || submitting}
                  onClick={() => setPayoutMethod("bank")}
                  className={cn(
                    "inline-flex items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition-all ease-apple focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
                    payoutMethod === "bank"
                      ? "bg-card text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Landmark className="h-3.5 w-3.5" aria-hidden="true" />
                  Bank
                </button>
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="withdrawal-destination"
              className="block text-xs font-medium text-foreground"
            >
              {payoutMethod === "upi" ? "UPI ID" : "Bank account & IFSC"}
            </label>
            <input
              id="withdrawal-destination"
              type="text"
              maxLength={255}
              disabled={!canWithdrawAny || isLoading}
              value={payoutDestination}
              onChange={(e) => {
                setPayoutDestination(e.target.value);
                setFormError(null);
              }}
              placeholder={
                payoutMethod === "upi"
                  ? "name@okaxis"
                  : "Account number, IFSC code, and account holder name"
              }
              className="h-11 w-full rounded-xl border border-input bg-background px-3.5 text-sm text-foreground placeholder:text-muted-foreground/70 transition-all ease-apple focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:opacity-60"
            />
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={!canSubmit || !canWithdrawAny || isLoading}
              className="inline-flex h-10 items-center gap-1.5 rounded-full bg-primary px-6 text-sm font-medium text-primary-foreground shadow-sm transition-all ease-apple hover:brightness-105 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-55"
            >
              {submitting ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
              )}
              {submitting ? "Submitting..." : "Request Withdrawal"}
            </button>
          </div>
        </form>
      </section>

      <section aria-labelledby="withdrawal-history-heading" className="mt-12">
        <div className="flex items-center justify-between gap-4">
          <h2
            id="withdrawal-history-heading"
            className="text-xl font-semibold tracking-display text-foreground"
          >
            Withdrawal History
          </h2>
          {!isLoading && withdrawals.length > 0 && (
            <span className="rounded-full bg-secondary px-3 py-1 text-xs font-medium tabular-nums text-muted-foreground">
              {withdrawals.length} {withdrawals.length === 1 ? "request" : "requests"}
            </span>
          )}
        </div>

        <div className="mt-4 overflow-hidden rounded-3xl surface-hairline bg-card shadow-apple-sm">
          {authLoading || isLoading ? (
            <div aria-hidden="true" className="h-36 animate-pulse bg-card" />
          ) : withdrawals.length === 0 ? (
            <div className="p-10 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-secondary text-muted-foreground">
                <Wallet className="h-6 w-6" strokeWidth={1.7} aria-hidden="true" />
              </div>
              <p className="mt-4 text-sm font-medium text-foreground">No withdrawals yet</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Submitted payout requests and their review status will appear here.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-black/[0.06] bg-secondary/40 text-xs font-medium text-muted-foreground dark:border-white/[0.08]">
                    <th className="px-5 py-3.5 font-medium">Requested</th>
                    <th className="px-5 py-3.5 font-medium">Amount</th>
                    <th className="px-5 py-3.5 font-medium">Method</th>
                    <th className="px-5 py-3.5 font-medium">Destination</th>
                    <th className="px-5 py-3.5 font-medium">Status</th>
                    <th className="px-5 py-3.5 font-medium">Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
                  {withdrawals.map((item) => {
                    const statusMeta = WITHDRAWAL_STATUS_META[item.status];
                    return (
                      <tr key={item.id} className="transition-colors hover:bg-secondary/30">
                        <td className="whitespace-nowrap px-5 py-4 text-xs tabular-nums text-foreground">
                          <div className="font-medium">{formatDateTime(item.created_at)}</div>
                          <div className="text-[11px] text-muted-foreground">#{item.id}</div>
                        </td>
                        <td className="whitespace-nowrap px-5 py-4 font-semibold tabular-nums text-foreground">
                          {formatInr(item.amount)}
                        </td>
                        <td className="whitespace-nowrap px-5 py-4 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                          {item.payout_method}
                        </td>
                        <td className="max-w-[200px] truncate px-5 py-4 text-xs text-foreground">
                          {item.payout_destination}
                        </td>
                        <td className="whitespace-nowrap px-5 py-4">
                          <span
                            className={cn(
                              "inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold",
                              statusMeta.className,
                            )}
                          >
                            {statusMeta.label}
                          </span>
                          {item.processed_at && (
                            <p className="mt-1 text-[11px] tabular-nums text-muted-foreground">
                              {formatDateTime(item.processed_at)}
                            </p>
                          )}
                        </td>
                        <td className="max-w-[220px] px-5 py-4 text-xs text-muted-foreground">
                          {item.admin_note || "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
