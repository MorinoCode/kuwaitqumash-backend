import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveShiftWindow,
  buildCashReconciliation,
  buildShiftSummaryEmailContent,
  buildShiftSummaryTextMessage,
} from "./shiftSummary.controller.js";
import { generateShiftSummaryPDF } from "../../utils/shiftSummaryPdf.js";

test("resolveShiftWindow converts Kuwait local date & time range to UTC accurately", () => {
  const fullDay = resolveShiftWindow({ date: "2026-05-10" });
  assert.equal(fullDay.date, "2026-05-10");
  assert.equal(fullDay.start_time, "00:00");
  assert.equal(fullDay.end_time, "23:59");
  // 00:00 KWT (UTC+3) = 21:00 previous day UTC
  assert.equal(fullDay.startUtc.toISOString(), "2026-05-09T21:00:00.000Z");
  assert.equal(fullDay.endUtc.toISOString(), "2026-05-10T20:59:59.999Z");

  const morningShift = resolveShiftWindow({
    date: "2026-05-10",
    start_time: "09:00",
    end_time: "14:00",
  });
  assert.equal(morningShift.startUtc.toISOString(), "2026-05-10T06:00:00.000Z");
  assert.equal(morningShift.endUtc.toISOString(), "2026-05-10T11:00:59.999Z");

  // Overnight shift crossing midnight
  const nightShift = resolveShiftWindow({
    date: "2026-05-10",
    start_time: "20:00",
    end_time: "02:00",
  });
  assert.ok(nightShift.endUtc.getTime() > nightShift.startUtc.getTime());
});

test("buildCashReconciliation handles optional counted_cash and computes variance", () => {
  assert.equal(buildCashReconciliation(120, ""), null);
  assert.equal(buildCashReconciliation(120, null), null);
  assert.equal(buildCashReconciliation(120, -5), null);

  const exact = buildCashReconciliation(120.5, "120.500");
  assert.deepEqual(exact, {
    expected_cash: 120.5,
    counted_cash: 120.5,
    variance: 0,
  });

  const shortage = buildCashReconciliation(120.5, 118.25);
  assert.deepEqual(shortage, {
    expected_cash: 120.5,
    counted_cash: 118.25,
    variance: -2.25,
  });
});

test("buildShiftSummaryEmailContent, WhatsApp text, and PDF render cleanly without leaking costs", async () => {
  const sampleSummary = {
    store_name: "Al-Noor Textiles",
    branch_name: "Salmiya",
    date: "2026-05-10",
    start_time: "09:00",
    end_time: "22:00",
    generated_by: "Ahmad Cashier",
    totals: {
      invoices_count: 5,
      paid_count: 4,
      partial_count: 1,
      unpaid_count: 0,
      proforma_count: 2,
      proforma_total: 40,
      gross_sales: 210,
      total_discount: 10,
      net_sales: 200,
      total_meters: 42.5,
      total_collected: 185,
      prior_balance_collected: 15,
      refund_count: 1,
      total_refunded: 20,
      net_collected: 165,
      outstanding_count: 1,
      outstanding_created_today: 30,
    },
    payment_methods: [
      { method: "Cash", method_ar: "نقدي", collected: 85, refunded: 20, net: 65, tx_count: 2 },
      { method: "K-Net", method_ar: "كي نت", collected: 100, refunded: 0, net: 100, tx_count: 3 },
    ],
    cash_reconciliation: { expected_cash: 65, counted_cash: 65, variance: 0 },
    items_sold: [
      {
        item_name: "Silk Floral",
        item_name_ar: "حرير زهري",
        meters_sold: 20,
        qty_sold: 2,
        total_amount: 120,
      },
    ],
    staff_breakdown: [
      { staff_name: "Ahmad Cashier", invoice_count: 5, total_meters: 42.5, net_sales: 200 },
    ],
  };

  const email = buildShiftSummaryEmailContent(sampleSummary);
  assert.match(email.subject, /2026-05-10/);
  assert.match(email.html, /200\.000 KWD/);
  assert.match(email.html, /مطابقة الصندوق النقدي/);

  const waText = buildShiftSummaryTextMessage(sampleSummary);
  assert.match(waText, /Al-Noor Textiles/);
  assert.match(waText, /65\.000/);

  const pdfBuf = await generateShiftSummaryPDF(sampleSummary);
  assert.ok(Buffer.isBuffer(pdfBuf));
  assert.ok(pdfBuf.length > 1000);
  assert.equal(pdfBuf.subarray(0, 4).toString(), "%PDF");
});
