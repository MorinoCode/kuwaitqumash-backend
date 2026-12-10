import test from "node:test";
import assert from "node:assert/strict";
import {
  toFils,
  fromFils,
  formatFils,
  roundKwd,
  sumToFils,
  computeLineGrossFils,
  computeWeightedAverageCost,
} from "./filsMath.js";

test("toFils and fromFils handle 3-decimal KWD without float drift", () => {
  assert.equal(toFils("0.1") + toFils("0.2"), 300);
  assert.equal(fromFils(toFils("0.1") + toFils("0.2")), 0.3);
  assert.equal(toFils(1.005), 1005);
  assert.equal(toFils(-12.345), -12345);
  assert.equal(formatFils(125500), "125.500");
  assert.equal(roundKwd(0.3334), 0.333);
  assert.equal(roundKwd(0.3336), 0.334);
  assert.equal(sumToFils(["10.005", "20.005", "0.005"]), 30015);
});

test("computeLineGrossFils multiplies meters * price * qty cleanly", () => {
  assert.equal(computeLineGrossFils(3.5, 10, 2), 70000);
  assert.equal(computeLineGrossFils(0, 10, 1), 0);
});

test("computeWeightedAverageCost implements IAS 2 weighted average accurately", () => {
  // 10m @ 4 KWD + 10m @ 10 KWD = 20m @ 7 KWD
  assert.equal(computeWeightedAverageCost(10, 4, 10, 10), 7);
  // 20m @ 3 KWD + 10m @ 9 KWD = (60 + 90)/30 = 5 KWD
  assert.equal(computeWeightedAverageCost(20, 3, 10, 9), 5);
  // Sold out destination (0m @ 4 KWD) receives 15m @ 10 KWD -> 10 KWD
  assert.equal(computeWeightedAverageCost(0, 4, 15, 10), 10);
  // Existing 10m @ 6 KWD receives 5m @ 0 KWD (unspecified cost) -> preserves 6 KWD
  assert.equal(computeWeightedAverageCost(10, 6, 5, 0), 6);
  // Existing 10m @ 0 KWD receives 5m @ 8 KWD -> adopts 8 KWD
  assert.equal(computeWeightedAverageCost(10, 0, 5, 8), 8);
});
