// Bitcoin Lightning ↔ Base USDC through https://arkade.exchange.
//
// The bridge only speaks Lightning on the Bitcoin side: a Lightning Address or
// LNURL, never an onchain address or an Arkade address. Quotes are created on the server in
// `review` and expire; confirming locks `pay_to` (a BOLT11 invoice, or a Base
// deposit address) and the wallet then pays that instruction itself.
import { BASE_USDC } from "../../config/network";
import { isValidBitcoinAddressMainnet } from "../../lib/bitcoin/address";
import { getEthereumAddress } from "../../lib/secureKeyStorage";
import { isValidEvmAddress } from "../../lib/validation";
import { getArkadeBoardingAddress } from "../arkade/ArkadeAddressService";
import { payArkadeLightningInvoice } from "../arkade/ArkadeLightningSendService";
import {
  getArkadeLnurlStatus,
  getArkadeLnurlStatusPersisted,
} from "../arkade/ArkadeLnurlService";
import { sendTokenOnBase } from "../base/BaseTokenTransferService";
import {
  isLightningAddress,
  isLnurlPaymentInput,
} from "../bitcoin/LnurlService";
import { ownBitcoinDestinations } from "../bitcoin/ownDestinations";
import { finishInFlight, startSwapInFlight } from "../money/announce";
import type { V2CommitConsent } from "../swapkit/SwapKitV2CommitFlow";
import { applyV2TerminalBalances } from "../swapkit/SwapKitV2MoveAccounting";
import { noteV2MovePaid, noteV2MoveStatus } from "../swapkit/SwapKitV2MoveStatus";
import {
  bridgeExpiryMs,
  parseBridgeSats,
  parseBridgeUsdc,
  usdcToMicroUnits,
} from "./ArkadeExchangeAmounts";
import {
  type ArkadeExchangePayment,
  confirmArkadeExchangePayment,
  createArkadeExchangePayment,
  getArkadeExchangeLimits,
  getArkadeExchangePayment,
} from "./ArkadeExchangeClient";
import {
  patchArkadeExchangePayment,
  upsertArkadeExchangePayment,
} from "./ArkadeExchangeStore";
import { startArkadeExchangeTracking } from "./ArkadeExchangeTracker";

export const ARKADE_EXCHANGE_PROVIDER = "arkade-exchange";

export type ArkadeExchangeQuoteDetail = {
  via: "arkade-exchange";
  paymentId: string;
  direction: "btc_to_usdc" | "usdc_to_btc";
  sendAmount: number;
  receiveAmount: number;
  settleTarget: string;
  refund: string;
  destination: "wallet" | "card" | "external";
  sendSource: "arkade" | "onchain";
};

export type ArkadeExchangePricedQuote = {
  paymentId: string;
  sendAmount: number;
  receiveAmount: number;
  expiresAt: number | null;
  detail: ArkadeExchangeQuoteDetail;
};

const LIGHTNING_REQUIRED =
  "A Lightning address is required to swap with Arkade Exchange. Claim a username and try again.";

async function ownLightningAddress(): Promise<string> {
  const cached = await getArkadeLnurlStatusPersisted();
  const fromCache = String(cached?.lightningAddress || "").trim();
  if (fromCache) return fromCache;
  const live = await getArkadeLnurlStatus(undefined, {
    allowPrompt: false,
    reason: "arkade_exchange",
  });
  const address = String(live?.lightningAddress || "").trim();
  if (!address) throw new Error(LIGHTNING_REQUIRED);
  return address;
}

function amountsOf(
  payment: ArkadeExchangePayment,
  direction: "btc_to_usdc" | "usdc_to_btc",
): { sendAmount: number; receiveAmount: number } {
  const sats = parseBridgeSats(payment.amount_sats);
  const usdc = parseBridgeUsdc(payment.amount_usdc);
  if (sats == null || usdc == null) {
    throw new Error("Arkade Exchange returned a quote without amounts.");
  }
  return direction === "btc_to_usdc"
    ? { sendAmount: sats, receiveAmount: usdc }
    : { sendAmount: usdc, receiveAmount: sats };
}

async function createQuote(args: {
  direction: "btc_to_usdc" | "usdc_to_btc";
  amountSats?: number;
  amountUsdc?: number;
  recipient: string;
  refund: string;
}): Promise<ArkadeExchangePayment> {
  return createArkadeExchangePayment({
    direction: args.direction,
    recipient: args.recipient,
    refund: args.refund,
    ...(args.direction === "btc_to_usdc"
      ? { amount_sats: String(Math.round(args.amountSats ?? 0)) }
      : { amount_usdc: usdcToMicroUnits(args.amountUsdc ?? 0) }),
  });
}

/** True when this USDC → Bitcoin settle target is one the bridge can pay. */
export async function usdcToBtcUsesArkadeExchange(
  settleTarget: string,
): Promise<boolean> {
  const target = settleTarget.trim();
  if (!target) return false;
  if (isLnurlPaymentInput(target) || isLightningAddress(target)) return true;
  if (!isValidBitcoinAddressMainnet(target)) return false;
  const boarding = await getArkadeBoardingAddress().catch(() => "");
  return Boolean(boarding) && boarding.toLowerCase() === target.toLowerCase();
}

export async function arkadeExchangeAmountBounds(from: string): Promise<{
  min: number | null;
  max: number | null;
}> {
  try {
    const limits = await getArkadeExchangeLimits();
    if (from === "USDC_BASE") {
      const min = parseBridgeUsdc(limits.min_usdc);
      const max = parseBridgeUsdc(limits.max_usdc);
      return { min, max };
    }
    const min = limits.min_sats ? parseBridgeSats(limits.min_sats) : null;
    const max = limits.max_sats ? parseBridgeSats(limits.max_sats) : null;
    return { min, max };
  } catch {
    return { min: null, max: null };
  }
}

async function priceQuote(args: {
  direction: "btc_to_usdc" | "usdc_to_btc";
  deposit: number;
  exactReceive?: number;
  recipient: string;
  refund: string;
}): Promise<ArkadeExchangePayment> {
  const payment = await createQuote({
    direction: args.direction,
    recipient: args.recipient,
    refund: args.refund,
    ...(args.direction === "btc_to_usdc" ? { amountSats: args.deposit } : { amountUsdc: args.deposit }),
  });
  if (args.exactReceive === undefined) return payment;
  const { receiveAmount } = amountsOf(payment, args.direction);
  if (receiveAmount + 1e-9 < args.exactReceive) {
    throw new Error("Arkade Exchange cannot deliver the requested amount.");
  }
  return payment;
}

export async function quoteArkadeExchangeBtcToUsdc(args: {
  sats: number;
  settleTarget: string;
  destination: "wallet" | "card" | "external";
  sendSource: "arkade" | "onchain";
  exactReceive?: number;
}): Promise<ArkadeExchangePricedQuote> {
  const recipient = args.settleTarget.trim();
  if (!isValidEvmAddress(recipient))
    throw new Error("A Base USDC address is required.");
  const refund = await ownLightningAddress();
  const payment = await priceQuote({
    direction: "btc_to_usdc",
    deposit: args.sats,
    recipient,
    refund,
    ...(args.exactReceive !== undefined
      ? { exactReceive: args.exactReceive }
      : {}),
  });
  const amounts = amountsOf(payment, "btc_to_usdc");
  return {
    paymentId: payment.id,
    ...amounts,
    expiresAt: bridgeExpiryMs(payment.expires_at),
    detail: {
      via: "arkade-exchange",
      paymentId: payment.id,
      direction: "btc_to_usdc",
      sendAmount: amounts.sendAmount,
      receiveAmount: amounts.receiveAmount,
      settleTarget: recipient,
      refund,
      destination: args.destination,
      sendSource: args.sendSource,
    },
  };
}

export async function quoteArkadeExchangeUsdcToBtc(args: {
  usdc: number;
  settleTarget: string;
  destination?: "external";
  exactReceiveSats?: number;
}): Promise<ArkadeExchangePricedQuote> {
  const lightning = await ownLightningAddress();
  const recipient =
    isLnurlPaymentInput(args.settleTarget) ||
    isLightningAddress(args.settleTarget)
      ? args.settleTarget.trim()
      : lightning;
  const owner = await getEthereumAddress();
  if (!owner || !isValidEvmAddress(owner))
    throw new Error("Base wallet address not available.");
  const payment = await priceQuote({
    direction: "usdc_to_btc",
    deposit: args.usdc,
    recipient,
    refund: owner,
    ...(args.exactReceiveSats !== undefined
      ? { exactReceive: args.exactReceiveSats }
      : {}),
  });
  const amounts = amountsOf(payment, "usdc_to_btc");
  return {
    paymentId: payment.id,
    ...amounts,
    expiresAt: bridgeExpiryMs(payment.expires_at),
    detail: {
      via: "arkade-exchange",
      paymentId: payment.id,
      direction: "usdc_to_btc",
      sendAmount: amounts.sendAmount,
      receiveAmount: amounts.receiveAmount,
      settleTarget: recipient,
      refund: owner,
      destination: args.destination === "external" ? "external" : "wallet",
      sendSource: "arkade",
    },
  };
}

async function waitForConsent(
  consent: V2CommitConsent | undefined,
  paymentId: string,
): Promise<void> {
  if (!consent) return;
  if (consent.abandoned?.())
    throw new Error("The review was closed before the payment started.");
  await consent.given();
  if (consent.abandoned?.())
    throw new Error("The review was closed before the payment started.");
}

export async function executeArkadeExchangeQuote(args: {
  detail: ArkadeExchangeQuoteDetail;
  from: string;
  to: string;
  onStatus?: (text: string) => void;
  onOrderId?: (orderId: string) => void;
  consent?: V2CommitConsent;
}): Promise<{ orderId: string; txHash: string | null; sentAmount: number }> {
  const { detail } = args;
  // The review tap is the confirmation. Nothing is announced, held, or paid
  // before it. The sheet hands off at onConfirmed, which must happen before
  // the payment so the balance hold is armed first.
  await waitForConsent(args.consent, detail.paymentId);
  args.consent?.onConfirmed?.(detail.paymentId);
  args.onOrderId?.(detail.paymentId);

  const failHandoff = async (
    error: unknown,
  ): Promise<{ orderId: string; txHash: string | null; sentAmount: number }> => {
    const live = await getArkadeExchangePayment(detail.paymentId).catch(() => null);
    if (live && (live.status === "sending" || live.status === "delivered")) {
      await patchArkadeExchangePayment(detail.paymentId, { paid: true, status: live.status });
      noteV2MovePaid(detail.paymentId);
      startArkadeExchangeTracking(detail.paymentId);
      const amounts = amountsOf(live, detail.direction);
      return { orderId: detail.paymentId, txHash: null, sentAmount: amounts.sendAmount };
    }
    noteV2MoveStatus({
      orderId: detail.paymentId,
      status: "FAILED",
      from: args.from,
      to: args.to,
      failureReason: "The Arkade Exchange payment did not go through.",
    });
    applyV2TerminalBalances(
      {
        orderId: detail.paymentId,
        from: args.from,
        to: args.to,
        ...(detail.destination === "card" ? { destination: "card" as const } : {}),
      },
      "FAILED",
    );
    await finishInFlight(detail.paymentId).catch(() => {});
    throw error instanceof Error ? error : new Error(String(error));
  };

  try {
    const live = await getArkadeExchangePayment(detail.paymentId);
    if (
      live.status === "expired" ||
      (bridgeExpiryMs(live.expires_at) ?? Number.POSITIVE_INFINITY) < Date.now()
    ) {
      throw new Error("This quote has expired. Check the price again.");
    }

    args.onStatus?.("Confirming the Arkade Exchange quote");
    const confirmed =
      live.status === "review" ? await confirmArkadeExchangePayment(detail.paymentId) : live;
    const payTo = String(confirmed.pay_to || "").trim();
    if (!payTo) throw new Error("Arkade Exchange did not return payment instructions.");
    const confirmedAmounts = amountsOf(confirmed, detail.direction);

    await upsertArkadeExchangePayment({
      id: detail.paymentId,
      direction: detail.direction,
      from: args.from,
      to: args.to,
      sendAmount: confirmedAmounts.sendAmount,
      receiveAmount: confirmedAmounts.receiveAmount,
      settleTarget: detail.settleTarget,
      ...(detail.destination === "card" || detail.destination === "external"
        ? { destination: detail.destination }
        : {}),
      sendSource: detail.sendSource,
      paid: false,
      txHash: null,
      status: confirmed.status,
      createdAt: Date.now(),
    });
    await startSwapInFlight({
      orderId: detail.paymentId,
      from: args.from,
      to: args.to,
      sendAmount: confirmedAmounts.sendAmount,
      receiveAmount: confirmedAmounts.receiveAmount,
      settleTarget: detail.settleTarget,
      own: {
        ...(await ownBitcoinDestinations()),
        evm: await getEthereumAddress(),
        lightning: await ownLightningAddress().catch(() => null),
      },
      cardPocket: detail.destination === "card" ? "USD" : null,
    }).catch(() => {});

    let txHash: string | null = null;
    if (detail.direction === "btc_to_usdc") {
      args.onStatus?.("Paying the Lightning invoice");
      const paid = await payArkadeLightningInvoice({
        invoice: payTo,
        amountSats: confirmedAmounts.sendAmount,
      });
      txHash = paid.paymentHash ?? null;
    } else {
      if (!isValidEvmAddress(payTo)) {
        throw new Error("Arkade Exchange returned an invalid Base deposit address.");
      }
      args.onStatus?.("Sending USDC on Base");
      const sent = await sendTokenOnBase({
        toAddress: payTo as `0x${string}`,
        amount: confirmedAmounts.sendAmount,
        tokenAddress: BASE_USDC.address,
        tokenDecimals: BASE_USDC.decimals,
      });
      txHash = sent.hash;
    }

    await patchArkadeExchangePayment(detail.paymentId, {
      paid: true,
      txHash,
      status: "waiting",
    });
    noteV2MovePaid(detail.paymentId);
    startArkadeExchangeTracking(detail.paymentId);
    return {
      orderId: detail.paymentId,
      txHash,
      sentAmount: confirmedAmounts.sendAmount,
    };
  } catch (error) {
    return failHandoff(error);
  }
}

export function isArkadeExchangeDetail(
  detail: unknown,
): detail is ArkadeExchangeQuoteDetail {
  return Boolean(
    detail &&
      typeof detail === "object" &&
      (detail as { via?: unknown }).via === "arkade-exchange" &&
      typeof (detail as { paymentId?: unknown }).paymentId === "string",
  );
}
