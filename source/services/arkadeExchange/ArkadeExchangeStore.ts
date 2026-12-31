// Durable rows for in-flight Arkade Exchange payments. The tracker resumes
// them on sign-in and foreground; a restart must not lose a paid bridge.
import AsyncStorage from "@react-native-async-storage/async-storage";

const STORAGE_KEY = "nuri.arkadeExchange.payments.v1";

export type ArkadeExchangeStoredPayment = {
  id: string;
  direction: "btc_to_usdc" | "usdc_to_btc";
  from: string;
  to: string;
  sendAmount: number;
  receiveAmount: number;
  settleTarget: string;
  destination?: "card" | "external";
  sendSource?: "arkade" | "onchain";
  paid: boolean;
  txHash: string | null;
  status: string;
  createdAt: number;
};

let cache: ArkadeExchangeStoredPayment[] | null = null;

async function load(): Promise<ArkadeExchangeStoredPayment[]> {
  if (cache) return cache;
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    cache = Array.isArray(parsed)
      ? (parsed as ArkadeExchangeStoredPayment[])
      : [];
  } catch {
    cache = [];
  }
  return cache;
}

async function save(rows: ArkadeExchangeStoredPayment[]): Promise<void> {
  cache = rows;
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(rows));
}

export async function listArkadeExchangePayments(): Promise<
  ArkadeExchangeStoredPayment[]
> {
  return [...(await load())];
}

export async function upsertArkadeExchangePayment(
  row: ArkadeExchangeStoredPayment,
): Promise<void> {
  const rows = await load();
  const next = rows.filter((entry) => entry.id !== row.id);
  next.push(row);
  await save(next);
}

export async function patchArkadeExchangePayment(
  id: string,
  patch: Partial<ArkadeExchangeStoredPayment>,
): Promise<ArkadeExchangeStoredPayment | null> {
  const rows = await load();
  const index = rows.findIndex((entry) => entry.id === id);
  if (index < 0) return null;
  const updated = { ...rows[index], ...patch, id };
  const next = rows.slice();
  next[index] = updated;
  await save(next);
  return updated;
}

export async function removeArkadeExchangePayment(id: string): Promise<void> {
  const rows = await load();
  await save(rows.filter((entry) => entry.id !== id));
}
