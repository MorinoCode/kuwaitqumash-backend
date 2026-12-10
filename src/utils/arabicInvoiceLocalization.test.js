import test from "node:test";
import assert from "node:assert/strict";
import {
  toArabicFabricType,
  toArabicColor,
  toArabicPaymentMethod,
  translatePhraseToArabic,
  buildAutoArabicItemName,
  resolveArabicInvoiceItemName,
} from "./arabicInvoiceLocalization.js";

test("translates standard fabric types and colors from English and Persian to Kuwait Arabic", () => {
  assert.equal(toArabicFabricType("Silk"), "حرير");
  assert.equal(toArabicFabricType("ابریشم"), "حرير");
  assert.equal(toArabicFabricType("Velvet"), "مخمل");
  assert.equal(toArabicColor("Navy"), "كحلي");
  assert.equal(toArabicColor("Sky Blue"), "أزرق سماوي");
  assert.equal(toArabicColor("مشکی"), "أسود");
});

test("translates all payment methods to Kuwait Arabic", () => {
  assert.equal(toArabicPaymentMethod("Cash"), "نقدي");
  assert.equal(toArabicPaymentMethod("K-Net"), "كي نت");
  assert.equal(toArabicPaymentMethod("Visa/Master"), "فيزا / ماستر");
  assert.equal(toArabicPaymentMethod("Link"), "رابط دفع");
});

test("translatePhraseToArabic translates multi-word English fabric descriptions cleanly", () => {
  assert.equal(
    translatePhraseToArabic("Italian Silk Floral Black"),
    "إيطالي حرير زهري أسود",
  );
  assert.equal(
    translatePhraseToArabic("Royal Velvet Sky Blue"),
    "ملكي مخمل أزرق سماوي",
  );
});

test("resolveArabicInvoiceItemName prioritizes explicit item_name_ar and appends Arabic color without duplication", () => {
  assert.equal(
    resolveArabicInvoiceItemName({
      item_name: "Italian Silk",
      item_name_ar: "حرير إيطالي فاخر",
      fabric_type: "Silk",
      color: "Gold",
    }),
    "حرير إيطالي فاخر (ذهبي)",
  );

  // When color is already inside item_name_ar, do not duplicate
  assert.equal(
    resolveArabicInvoiceItemName({
      item_name: "Gold Silk",
      item_name_ar: "حرير ذهبي ملكي",
      color: "Gold",
    }),
    "حرير ذهبي ملكي",
  );

  // When item_name_ar is absent (legacy DB items), auto-translate to Arabic
  assert.equal(
    resolveArabicInvoiceItemName({
      item_name: "Cotton Plain White",
      fabric_type: "Cotton",
      color: "White",
    }),
    "قطن سادة أبيض",
  );
});

test("buildAutoArabicItemName falls back to fabric/pattern/color when item_name has no known Arabic tokens", () => {
  assert.equal(
    buildAutoArabicItemName({
      item_name: "XYZ-99",
      fabric_type: "Linen",
      pattern: "Striped",
      color: "Beige",
    }),
    "قماش كتان مخطط بيج",
  );
});
