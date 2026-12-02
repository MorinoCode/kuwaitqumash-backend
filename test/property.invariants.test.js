import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { applySaleToStock, applyRefundToStock } from "../src/utils/stock.js";
import { normalizeToLatinDigits } from "../src/utils/normalizeNumbers.js";
import { canonicalizePhoneKey } from "../src/utils/phone.utils.js";
import { resolveArabicInvoiceItemName } from "../src/utils/arabicInvoiceLocalization.js";

const round3 = (n) => Math.round(n * 1000) / 1000;

test("property: applySaleToStock + applyRefundToStock conserves total meters across randomized cuts", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 50 }), // initial quantity (rolls)
      fc.integer({ min: 100, max: 50000 }).map((n) => n / 1000), // length_m per roll (0.100m - 50.000m)
      fc.integer({ min: 1, max: 100 }), // percentage of stock to sell (1% - 100%)
      (initialQty, initialLengthM, sellPct) => {
        const beforeTotal = round3(initialQty * initialLengthM);
        const metersToSell = round3(Math.max(0.001, (beforeTotal * sellPct) / 100));
        if (metersToSell > beforeTotal) return;

        const saleRes = applySaleToStock(
          { quantity: initialQty, length_m: initialLengthM },
          metersToSell,
          1,
        );
        assert.equal(saleRes.ok, true);
        assert.ok(saleRes.quantity >= 0, "quantity must never be negative");
        assert.ok(saleRes.length_m >= 0, "length_m must never be negative");
        assert.ok(
          Math.abs(saleRes.remainingMeters - (beforeTotal - metersToSell)) <= 0.01,
          `remaining meters drifted: before=${beforeTotal}, sold=${metersToSell}, after=${saleRes.remainingMeters}`,
        );

        // Full refund of the exact sold meters must restore total stock meters
        // (note: rounding per-roll length_m to 3 decimals can shift by up to rolls * 0.0005m)
        const refundRes = applyRefundToStock(
          { quantity: saleRes.quantity, length_m: saleRes.length_m },
          metersToSell,
          1,
        );
        assert.ok(refundRes.quantity >= 1);
        assert.ok(refundRes.length_m > 0);
        const maxRoundingDrift = Math.max(0.02, initialQty * 0.001);
        assert.ok(
          Math.abs(refundRes.totalMeters - beforeTotal) <= maxRoundingDrift,
          `refund did not conserve meters: initial=${beforeTotal}, restored=${refundRes.totalMeters}, tol=${maxRoundingDrift}`,
        );
      },
    ),
    { numRuns: 250 },
  );
});

test("property: applySaleToStock always rejects overselling and non-positive meters", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 20 }),
      fc.integer({ min: 100, max: 20000 }).map((n) => n / 1000),
      fc.integer({ min: 10, max: 50000 }).map((n) => n / 1000),
      (qty, lengthM, extraMeters) => {
        const total = round3(qty * lengthM);
        const over = applySaleToStock({ quantity: qty, length_m: lengthM }, total + extraMeters, 1);
        assert.equal(over.ok, false);
        assert.equal(over.reason, "insufficient");

        const zero = applySaleToStock({ quantity: qty, length_m: lengthM }, 0, 1);
        assert.equal(zero.ok, false);
        assert.equal(zero.reason, "invalid-meters");

        const neg = applySaleToStock({ quantity: qty, length_m: lengthM }, -extraMeters, 1);
        assert.equal(neg.ok, false);
        assert.equal(neg.reason, "invalid-meters");
      },
    ),
    { numRuns: 150 },
  );
});

test("property: normalizeToLatinDigits is idempotent and maps Arabic-Indic & Persian digits to ASCII", () => {
  const ARABIC = "٠١٢٣٤٥٦٧٨٩";
  const PERSIAN = "۰۱۲۳۴۵۶۷۸۹";
  fc.assert(
    fc.property(
      fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 1, maxLength: 18 }),
      (digits) => {
        const expected = digits.join("");
        const mixed = digits
          .map((d, idx) => (idx % 2 === 0 ? ARABIC[d] : PERSIAN[d]))
          .join("");
        const normalized = normalizeToLatinDigits(mixed);
        assert.equal(normalized, expected);
        assert.equal(normalizeToLatinDigits(normalized), normalized);
      },
    ),
    { numRuns: 200 },
  );
});

test("property: canonicalizePhoneKey produces identical canonical key for all Kuwait phone formats", () => {
  fc.assert(
    fc.property(
      fc.constantFrom("2", "4", "5", "6", "9"),
      fc.integer({ min: 1000000, max: 9999999 }),
      (prefix, rest) => {
        const s = `${prefix}${rest}`;
        const k1 = canonicalizePhoneKey(s);
        const k2 = canonicalizePhoneKey(`+965${s}`);
        const k3 = canonicalizePhoneKey(`00965 ${s.slice(0, 4)}-${s.slice(4)}`);
        const k4 = canonicalizePhoneKey(`965${s}`);
        assert.equal(k1, k2);
        assert.equal(k2, k3);
        assert.equal(k3, k4);
        assert.equal(k1, `965${s}`);
      },
    ),
    { numRuns: 200 },
  );
});

test("property: resolveArabicInvoiceItemName never throws on arbitrary input and always returns a non-empty string", () => {
  fc.assert(
    fc.property(
      fc.record({
        item_name: fc.option(fc.string({ maxLength: 60 }), { nil: undefined }),
        item_name_ar: fc.option(fc.string({ maxLength: 60 }), { nil: undefined }),
        fabric_type: fc.option(fc.string({ maxLength: 30 }), { nil: undefined }),
        pattern: fc.option(fc.string({ maxLength: 30 }), { nil: undefined }),
        color: fc.option(fc.string({ maxLength: 30 }), { nil: undefined }),
      }),
      (item) => {
        const result = resolveArabicInvoiceItemName(item);
        assert.equal(typeof result, "string");
        assert.ok(result.trim().length > 0);
      },
    ),
    { numRuns: 200 },
  );
});
