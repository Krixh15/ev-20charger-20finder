export const MIN_WITHDRAWAL_INR = 100;
const MIN_WITHDRAWAL_PAISE = MIN_WITHDRAWAL_INR * 100;
const DECIMAL_AMOUNT_RE = /^\d+(\.\d{1,2})?$/;

export function parseInrToPaise(value: number | string): number | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed || !DECIMAL_AMOUNT_RE.test(trimmed)) {
      return null;
    }
    const [whole, frac = ""] = trimmed.split(".");
    const paise = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
    return Number.isSafeInteger(paise) ? paise : null;
  }

  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  const scaled = value * 100;
  const rounded = Math.round(scaled);
  if (Math.abs(scaled - rounded) > 1e-6 || !Number.isSafeInteger(rounded)) {
    return null;
  }
  return rounded;
}

export function canRequestWithdrawal(
  amount: number | string,
  withdrawableBalance: number | string,
): boolean {
  const amountPaise = parseInrToPaise(amount);
  const balancePaise = parseInrToPaise(withdrawableBalance);
  if (amountPaise === null || balancePaise === null) {
    return false;
  }
  return amountPaise >= MIN_WITHDRAWAL_PAISE && amountPaise <= balancePaise;
}

export function getWithdrawalAmountError(
  amount: string,
  withdrawableBalance: string,
): string | null {
  const trimmed = amount.trim();
  if (!trimmed) return null;

  const amountPaise = parseInrToPaise(trimmed);
  if (amountPaise === null) {
    return "Enter a valid positive amount with up to 2 decimal places.";
  }
  if (amountPaise < MIN_WITHDRAWAL_PAISE) {
    return `Minimum withdrawal amount is ₹${MIN_WITHDRAWAL_INR}.00.`;
  }

  const balancePaise = parseInrToPaise(withdrawableBalance) ?? 0;
  if (amountPaise > balancePaise) {
    return "Amount exceeds your withdrawable balance.";
  }
  return null;
}
