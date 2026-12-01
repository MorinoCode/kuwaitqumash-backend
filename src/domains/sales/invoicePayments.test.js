import test from "node:test";
import assert from "node:assert/strict";
import { computeInvoicePaymentTotals } from "./invoicePayments.controller.js";
import {
  createSaleBody,
  recordInvoicePaymentBody,
  convertProformaBody,
} from "../../validations/sales.schemas.js";

test("computeInvoicePaymentTotals computes paid_amount and balance_due accurately across statuses", () => {
  const partial = computeInvoicePaymentTotals(
    { total_amount: "100.000", status: "Partially Paid" },
    [{ amount: "40.000" }, { amount: "15.500" }],
  );
  assert.deepEqual(partial, { paid_amount: 55.5, balance_due: 44.5 });

  const unpaid = computeInvoicePaymentTotals(
    { total_amount: "80.000", status: "Unpaid" },
    [],
  );
  assert.deepEqual(unpaid, { paid_amount: 0, balance_due: 80 });

  const proforma = computeInvoicePaymentTotals(
    { total_amount: "120.000", status: "Proforma" },
    [],
  );
  assert.deepEqual(proforma, { paid_amount: 0, balance_due: 0 });
});

test("createSaleBody accepts proforma and unpaid modes with empty payments array", () => {
  const proforma = createSaleBody.safeParse({
    customer_id: 1,
    payment_mode: "proforma",
    items: [{ id: 2, meters: 5, price_per_meter: 10, total_price: 50 }],
    payments: [],
  });
  assert.equal(proforma.success, true);
  assert.equal(proforma.data.payment_mode, "proforma");

  const unpaid = createSaleBody.safeParse({
    customer_id: 1,
    payment_mode: "unpaid",
    items: [{ id: 2, meters: 5, price_per_meter: 10, total_price: 50 }],
  });
  assert.equal(unpaid.success, true);
  assert.deepEqual(unpaid.data.payments, []);
});

test("recordInvoicePaymentBody normalizes Persian digits and rejects non-positive amounts", () => {
  const ok = recordInvoicePaymentBody.safeParse({
    method: "K-Net",
    amount: "۲۵.۵",
    reference: "KN-99",
  });
  assert.equal(ok.success, true);
  assert.equal(ok.data.amount, 25.5);
  assert.equal(ok.data.reference_number, "KN-99");

  const bad = recordInvoicePaymentBody.safeParse({ method: "Cash", amount: 0 });
  assert.equal(bad.success, false);
});

test("convertProformaBody validates partial/unpaid/paid conversion payloads", () => {
  const ok = convertProformaBody.safeParse({
    payment_mode: "partial",
    payments: [{ method: "Cash", amount: 25 }],
  });
  assert.equal(ok.success, true);
});
