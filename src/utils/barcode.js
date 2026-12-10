import crypto from "node:crypto";
import { toBarcodeSafeCode } from "./transliterate.js";

// Unambiguous uppercase alphanumeric charset (excludes 0, O, 1, I) for human-readable SKUs
const SKU_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const randomSkuSuffix = (length = 4) => {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += SKU_CHARS.charAt(crypto.randomInt(0, SKU_CHARS.length));
  }
  return out;
};

/**
 * Computes the official GS1 Modulo-10 check digit for a 12-digit EAN-13 payload.
 */
export const computeEan13CheckDigit = (digits12) => {
  const str = String(digits12 || "");
  if (!/^\d{12}$/.test(str)) {
    throw new Error("EAN-13 payload must be exactly 12 digits.");
  }
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    const digit = str.charCodeAt(i) - 48;
    sum += i % 2 === 0 ? digit : digit * 3;
  }
  return String((10 - (sum % 10)) % 10);
};

export const isValidEan13 = (value) => {
  const str = String(value || "").trim();
  if (!/^\d{13}$/.test(str)) return false;
  return computeEan13CheckDigit(str.slice(0, 12)) === str[12];
};

export const isValidUpcA = (value) => {
  const str = String(value || "").trim();
  if (!/^\d{12}$/.test(str)) return false;
  let sum = 0;
  for (let i = 0; i < 11; i += 1) {
    const digit = str.charCodeAt(i) - 48;
    sum += i % 2 === 0 ? digit * 3 : digit;
  }
  const check = String((10 - (sum % 10)) % 10);
  return check === str[11];
};

export const isValidEan8 = (value) => {
  const str = String(value || "").trim();
  if (!/^\d{8}$/.test(str)) return false;
  let sum = 0;
  for (let i = 0; i < 7; i += 1) {
    const digit = str.charCodeAt(i) - 48;
    sum += i % 2 === 0 ? digit * 3 : digit;
  }
  const check = String((10 - (sum % 10)) % 10);
  return check === str[7];
};

export const detectBarcodeFormat = (value) => {
  const str = String(value || "").trim();
  if (isValidEan13(str)) return "EAN13";
  if (isValidUpcA(str)) return "UPC";
  if (isValidEan8(str)) return "EAN8";
  return "CODE128";
};

/**
 * Generates a valid 13-digit GS1 In-Store EAN-13 barcode (prefix 200-299 is
 * reserved globally by GS1 for internal/in-store retail circulation).
 */
export const generateEan13Code = (prefix = "200") => {
  const cleanPrefix = /^\d{3}$/.test(prefix) ? prefix : "200";
  let body = "";
  for (let i = 0; i < 9; i += 1) {
    body += String(crypto.randomInt(0, 10));
  }
  const payload12 = `${cleanPrefix}${body}`;
  return `${payload12}${computeEan13CheckDigit(payload12)}`;
};

export const normalizeSku = (raw) => {
  if (!raw || typeof raw !== "string") return null;
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "-")
    .replace(/[^A-Z0-9._-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
  return cleaned || null;
};

const codePart = (value, length, fallback) => {
  if (!value || typeof value !== "string" || !value.trim()) return fallback;
  const safe = toBarcodeSafeCode(value.trim(), length);
  return safe && safe !== "X" ? safe : fallback;
};

/**
 * Generates a globally unique 13-digit GS1 In-Store EAN-13 barcode.
 */
export const generateUniqueBarcode = async (Model) => {
  let attempts = 0;
  while (attempts < 15) {
    const barcode = generateEan13Code("200");
    const existing = await Model.findOne({
      where: { barcode },
      attributes: ["id"],
      limit: 1,
    });
    if (!existing) {
      return barcode;
    }
    attempts += 1;
  }
  throw new Error(
    "Could not generate a unique EAN-13 barcode after multiple attempts.",
  );
};

/**
 * Generates a clean E-Commerce standard SKU (e.g. SI-FLO-BLK-7K9M), unique within
 * the target branch (or globally in the model if branchId is omitted).
 */
export const generateUniqueSku = async (
  Model,
  fabricType,
  pattern = null,
  color = null,
  branchId = null,
) => {
  const fabricCode = codePart(fabricType, 2, "FB");
  const patternCode = codePart(pattern, 3, "GEN");
  const colorCode = codePart(color, 3, "STD");

  let attempts = 0;
  while (attempts < 15) {
    const sku = `${fabricCode}-${patternCode}-${colorCode}-${randomSkuSuffix(4)}`;
    const where = branchId ? { sku, branch_id: branchId } : { sku };
    const existing = await Model.findOne({
      where,
      attributes: ["id"],
      limit: 1,
    });
    if (!existing) {
      return sku;
    }
    attempts += 1;
  }
  throw new Error("Could not generate a unique SKU after multiple attempts.");
};
