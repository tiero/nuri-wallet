import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

// The helpers live in the swap file. Load only that block so this test stays
// runnable under node, without the wallet's React Native imports.
const source = readFileSync(
  new URL("./ArkadeExchangeSwap.ts", import.meta.url),
  "utf8",
);
const start = source.indexOf("// Bridge amounts");
const end = source.indexOf("const asRecord");
if (start < 0 || end < 0 || end <= start) {
  throw new Error(
    "Arkade Exchange amount helpers are missing from ArkadeExchangeSwap.ts",
  );
}
const helpers = await import(
  `data:text/javascript,${encodeURIComponent(
    stripTypeScriptTypes(source.slice(start, end), { mode: "strip" }),
  )}`
);

assert.equal(helpers.parseBridgeSats("25257"), 25257);
assert.equal(helpers.parseBridgeSats("0.00025257 BTC · 25,257 sats"), null);
assert.equal(helpers.parseBridgeUsdc("12400000"), 12.4);
assert.equal(helpers.parseBridgeUsdc("1000000"), 1);
assert.equal(helpers.parseBridgeUsdc("12.4 USDC"), null);

console.log("ArkadeExchangeAmounts tests passed");
