// HTTP client for the public Arkade Bridge at https://arkade.exchange.
// No API key. CORS is open, so the PWA calls the host directly.
import { ARKADE_EXCHANGE_BASE_URL } from "../../config/endpoints";

export type ArkadeExchangeDirection = "btc_to_usdc" | "usdc_to_btc";

export type ArkadeExchangeStatus =
  | "review"
  | "waiting"
  | "sending"
  | "delivered"
  | "refunded"
  | "expired"
  | "unavailable";

export type ArkadeExchangeLimits = {
  min_usdc: string;
  max_usdc: string;
  min_sats: string | null;
  max_sats: string | null;
  quote_ttl_seconds: number;
  btc_usd: number | null;
};

export type ArkadeExchangePayment = {
  id: string;
  direction: ArkadeExchangeDirection;
  status: ArkadeExchangeStatus;
  status_url?: string | null;
  expires_at?: number | null;
  expires_in_seconds?: number | null;
  pay_to?: string | null;
  pay_amount?: string | null;
  refund?: string | null;
  recipient?: string | null;
  you_send?: string | null;
  recipient_gets?: string | null;
  minimum_received?: string | null;
  fee?: string | null;
  gas_note?: string | null;
  amount_sats?: string | null;
  amount_usdc?: string | null;
};

export class ArkadeExchangeError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ArkadeExchangeError";
    this.status = status;
  }
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${ARKADE_EXCHANGE_BASE_URL}${path}`, {
      ...init,
      headers: {
        "content-type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    throw new ArkadeExchangeError("Could not reach Arkade Exchange.", 0);
  }
  const body = asRecord(await response.json().catch(() => ({})));
  if (!response.ok) {
    const message = String(
      body.message ||
        body.error ||
        `Arkade Exchange returned ${response.status}.`,
    );
    throw new ArkadeExchangeError(message, response.status);
  }
  return body as T;
}

export async function getArkadeExchangeAvailability(): Promise<{
  available: boolean;
}> {
  const body = await request<{ available?: boolean }>("/v1/payments");
  return { available: body.available !== false };
}

export async function getArkadeExchangeLimits(): Promise<ArkadeExchangeLimits> {
  return request<ArkadeExchangeLimits>("/v1/payments/limits");
}

export async function createArkadeExchangePayment(body: {
  direction: ArkadeExchangeDirection;
  amount_sats?: string;
  amount_usdc?: string;
  recipient: string;
  refund: string;
}): Promise<ArkadeExchangePayment> {
  return request<ArkadeExchangePayment>("/v1/payments", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function confirmArkadeExchangePayment(
  id: string,
): Promise<ArkadeExchangePayment> {
  return request<ArkadeExchangePayment>(
    `/v1/payments/${encodeURIComponent(id)}/confirm`,
    {
      method: "POST",
      body: "{}",
    },
  );
}

export async function getArkadeExchangePayment(
  id: string,
): Promise<ArkadeExchangePayment> {
  return request<ArkadeExchangePayment>(
    `/v1/payments/${encodeURIComponent(id)}`,
  );
}

export function isArkadeExchangeTerminal(
  status: string | null | undefined,
): boolean {
  return (
    status === "delivered" || status === "refunded" || status === "expired"
  );
}
