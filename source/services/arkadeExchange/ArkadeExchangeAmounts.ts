// Parse the bridge's money strings into the units SwapQuote already uses:
// sats for Bitcoin, whole tokens for USDC.
import { SATS_PER_BTC } from "../../lib/bitcoin/convert";

const SATS = /^([0-9][0-9,]*)\s*sats$/i;
const BTC = /^([0-9]+(?:\.[0-9]+)?)\s*BTC$/i;
const USDC = /^([0-9]+(?:\.[0-9]+)?)\s*USDC$/i;

const finitePositive = (value: number): number | null =>
  Number.isFinite(value) && value > 0 ? value : null;

/** Integer sats from a bridge Bitcoin figure, or null when it cannot be read. */
export function parseBridgeSats(raw: unknown): number | null {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    return raw >= 1 && Number.isInteger(raw)
      ? raw
      : Math.round(raw * SATS_PER_BTC);
  }
  const text = String(raw ?? "").trim();
  if (!text) return null;
  const sats = SATS.exec(text);
  if (sats) return finitePositive(Number(sats[1].replace(/,/g, "")));
  const btc = BTC.exec(text);
  if (btc) {
    const value = Number(btc[1]);
    return Number.isFinite(value) && value > 0
      ? Math.round(value * SATS_PER_BTC)
      : null;
  }
  if (/^[0-9]+$/.test(text)) return finitePositive(Number(text));
  const asNumber = Number(text);
  if (!Number.isFinite(asNumber) || asNumber <= 0) return null;
  return asNumber >= 1 && Number.isInteger(asNumber)
    ? asNumber
    : Math.round(asNumber * SATS_PER_BTC);
}

/** Whole USDC tokens from a bridge dollar figure, or null when it cannot be read. */
export function parseBridgeUsdc(raw: unknown): number | null {
  if (typeof raw === "number") {
    return finitePositive(
      raw >= 1_000_000 && Number.isInteger(raw) ? raw / 1e6 : raw,
    );
  }
  const text = String(raw ?? "").trim();
  if (!text) return null;
  const usdc = USDC.exec(text);
  if (usdc) return finitePositive(Number(usdc[1]));
  if (/^[0-9]+$/.test(text)) {
    const units = Number(text);
    // Request fields are integer micro-units; a lone integer above 1 USDC is
    // treated as micro-units so `2000000` is 2 USDC, not two million.
    return finitePositive(units >= 1_000_000 ? units / 1e6 : units);
  }
  return finitePositive(Number(text));
}

/** USDC display amount → integer micro-units the create-quote body expects. */
export function usdcToMicroUnits(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0)
    throw new Error("Enter a positive USDC amount.");
  return String(Math.round(amount * 1e6));
}

/** Epoch ms from a bridge expiry that may be seconds or milliseconds. */
export function bridgeExpiryMs(raw: unknown): number | null {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n < 1e12 ? n * 1000 : n;
}
