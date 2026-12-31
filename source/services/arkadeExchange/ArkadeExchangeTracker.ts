// Poll exchange payments until they settle, and keep the move pill,
// in-flight rows and optimistic balances in step with the bridge.
import { finishInFlight } from "../money/announce";
import { applyV2TerminalBalances } from "../swapkit/SwapKitV2MoveAccounting";
import { noteV2MovePaid, noteV2MoveStatus, restoreV2Move } from "../swapkit/SwapKitV2MoveStatus";
import {
  ArkadeExchangeError,
  getArkadeExchangePayment,
  isArkadeExchangeTerminal,
} from "./ArkadeExchangeClient";
import {
  type ArkadeExchangeStoredPayment,
  listArkadeExchangePayments,
  patchArkadeExchangePayment,
  removeArkadeExchangePayment,
} from "./ArkadeExchangeStore";

const POLL_MS = 4_000;
const active = new Map<string, Promise<void>>();

const terminalStatus = (status: string): "COMPLETED" | "REFUNDED" | "FAILED" | null => {
  if (status === "delivered") return "COMPLETED";
  if (status === "refunded") return "REFUNDED";
  if (status === "expired") return "FAILED";
  return null;
};

const bridgeHasFunds = (status: string): boolean =>
  status === "sending" || status === "delivered" || status === "refunded";

async function settle(row: ArkadeExchangeStoredPayment, status: string): Promise<void> {
  const terminal = terminalStatus(status);
  if (!terminal) return;
  noteV2MoveStatus({
    orderId: row.id,
    status: terminal,
    from: row.from,
    to: row.to,
    ...(terminal === "FAILED" ? { failureReason: "The Arkade Exchange payment expired." } : {}),
  });
  applyV2TerminalBalances(
    {
      orderId: row.id,
      from: row.from,
      to: row.to,
      ...(row.destination === "card" ? { destination: "card" as const } : {}),
    },
    terminal,
  );
  await finishInFlight(row.id).catch(() => {});
  await removeArkadeExchangePayment(row.id);
}

async function pollOnce(id: string): Promise<boolean> {
  const rows = await listArkadeExchangePayments();
  const row = rows.find((entry) => entry.id === id);
  if (!row) return true;
  try {
    const payment = await getArkadeExchangePayment(id);
    const paid = row.paid || bridgeHasFunds(payment.status);
    await patchArkadeExchangePayment(id, { status: payment.status, paid });
    if (paid) noteV2MovePaid(id);
    noteV2MoveStatus({ orderId: id, status: payment.status, from: row.from, to: row.to });
    if (isArkadeExchangeTerminal(payment.status)) {
      await settle({ ...row, paid, status: payment.status }, payment.status);
      return true;
    }
  } catch (error) {
    if (error instanceof ArkadeExchangeError && error.status === 404) {
      await settle({ ...row, status: "expired" }, "expired");
      return true;
    }
    // A transient read leaves the row in place for the next poll.
  }
  return false;
}

async function drive(id: string): Promise<void> {
  while (true) {
    const done = await pollOnce(id);
    if (done) return;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

/** Follow one payment until the bridge reports a terminal status. */
export function startArkadeExchangeTracking(id: string): void {
  const key = String(id || "").trim();
  if (!key || active.has(key)) return;
  const run = drive(key).finally(() => {
    active.delete(key);
  });
  active.set(key, run);
}

/** Resume every stored payment after sign-in or a foreground return. */
export async function resumeArkadeExchangePayments(): Promise<void> {
  const rows = await listArkadeExchangePayments();
  for (const row of rows) {
    restoreV2Move({
      orderId: row.id,
      from: row.from,
      to: row.to,
      settleTarget: row.settleTarget,
      sendAmount: row.sendAmount,
      receiveAmount: row.receiveAmount,
    });
    startArkadeExchangeTracking(row.id);
  }
}
