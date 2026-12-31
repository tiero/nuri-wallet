// Bridge amounts are decimal integer strings: sats, or USDC units with 6 decimals.
// Display strings such as "0.00025 BTC · 25,000 sats" are not payment amounts.

const INTEGER = /^[0-9]+$/;

const positiveInt = (raw: unknown): number | null => {
  const text = String(raw ?? "").trim();
  if (!INTEGER.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
};

/** Integer sats from `amount_sats` or `min_sats` / `max_sats`. */
export function parseBridgeSats(raw: unknown): number | null {
  return positiveInt(raw);
}

/** Whole USDC from a micro-unit integer string such as `amount_usdc` or `min_usdc`. */
export function parseBridgeUsdc(raw: unknown): number | null {
  const units = positiveInt(raw);
  return units == null ? null : units / 1e6;
}

/** USDC display amount → integer micro-units the create-quote body expects. */
export function usdcToMicroUnits(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("Enter a positive USDC amount.");
  return String(Math.round(amount * 1e6));
}

/** Epoch ms. The live API sends milliseconds; values below 1e12 are seconds. */
export function bridgeExpiryMs(raw: unknown): number | null {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n < 1e12 ? n * 1000 : n;
}
