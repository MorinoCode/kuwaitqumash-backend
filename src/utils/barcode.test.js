import test from "node:test";
import assert from "node:assert/strict";
import {
  computeEan13CheckDigit,
  isValidEan13,
  isValidUpcA,
  isValidEan8,
  detectBarcodeFormat,
  generateEan13Code,
  generateUniqueBarcode,
  generateUniqueSku,
  normalizeSku,
} from "./barcode.js";

const modelWithExisting = (existingBarcodes = [], existingSkus = []) => ({
  findOne: async ({ where }) => {
    if (where.barcode && existingBarcodes.includes(where.barcode)) {
      return { id: 1 };
    }
    if (where.sku && existingSkus.includes(where.sku)) {
      return { id: 1 };
    }
    return null;
  },
});

test("computeEan13CheckDigit matches official GS1 Modulo-10 examples", () => {
  // Known GS1 EAN-13: 4006381333931 (check digit 1) and 6271000000018
  assert.equal(computeEan13CheckDigit("400638133393"), "1");
  assert.equal(isValidEan13("4006381333931"), true);
  assert.equal(isValidEan13("4006381333932"), false);
});

test("generateEan13Code produces valid 13-digit GS1 In-Store EAN-13 codes (200 prefix)", () => {
  for (let i = 0; i < 20; i += 1) {
    const code = generateEan13Code();
    assert.match(code, /^200\d{10}$/);
    assert.equal(isValidEan13(code), true);
  }
});

test("detectBarcodeFormat distinguishes EAN13, UPC, EAN8, and CODE128", () => {
  assert.equal(detectBarcodeFormat("4006381333931"), "EAN13");
  assert.equal(isValidUpcA("036000291452"), true);
  assert.equal(detectBarcodeFormat("036000291452"), "UPC");
  assert.equal(isValidEan8("96385074"), true);
  assert.equal(detectBarcodeFormat("96385074"), "EAN8");
  // Legacy alphanumeric SKU / barcode falls back to CODE128
  assert.equal(detectBarcodeFormat("SI-PLA-50-7K9M2X4P"), "CODE128");
  // Invalid check digit falls back to CODE128 so JsBarcode never crashes
  assert.equal(detectBarcodeFormat("4006381333939"), "CODE128");
});

test("generateUniqueBarcode retries until unique EAN-13 is found", async () => {
  const seen = new Set();
  const model = {
    findOne: async ({ where }) => {
      const duplicate = seen.size === 0;
      seen.add(where.barcode);
      return duplicate ? { id: 1 } : null;
    },
  };
  const barcode = await generateUniqueBarcode(model);
  assert.equal(isValidEan13(barcode), true);
  assert.equal(seen.size, 2);
});

test("generateUniqueSku produces readable uppercase E-Commerce SKU and respects branch uniqueness", async () => {
  const sku = await generateUniqueSku(
    modelWithExisting(),
    "Silk",
    "Floral",
    "Black",
    1,
  );
  assert.match(sku, /^SI-FLO-BLA-[A-Z0-9]{4}$/);

  const fallbackSku = await generateUniqueSku(modelWithExisting(), null);
  assert.match(fallbackSku, /^FB-GEN-STD-[A-Z0-9]{4}$/);
});

test("normalizeSku standardizes whitespace, casing, and strips unsafe chars", () => {
  assert.equal(normalizeSku("  silk floral 01  "), "SILK-FLORAL-01");
  assert.equal(normalizeSku("kuw_2026.A!@#"), "KUW_2026.A");
  assert.equal(normalizeSku("   "), null);
});
