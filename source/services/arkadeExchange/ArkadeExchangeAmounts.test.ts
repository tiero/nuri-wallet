import assert from "node:assert/strict";
import { parseBridgeSats, parseBridgeUsdc } from "./ArkadeExchangeAmounts.ts";

assert.equal(parseBridgeSats("25257"), 25257);
assert.equal(parseBridgeSats("0.00025257 BTC · 25,257 sats"), null);
assert.equal(parseBridgeUsdc("12400000"), 12.4);
assert.equal(parseBridgeUsdc("1000000"), 1);
assert.equal(parseBridgeUsdc("12.4 USDC"), null);

console.log("ArkadeExchangeAmounts tests passed");
