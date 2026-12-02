import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { generateSalesExcelBuffer } from "./salesExcel.js";

test("generateSalesExcelBuffer writes Arabic status, paid, balance due and localized payments", async () => {
  const buf = await generateSalesExcelBuffer([
    {
      invoice_number: "INV-1-10",
      status: "Partially Paid",
      createdAt: "2026-05-10T09:00:00.000Z",
      total_meters: 12,
      total_amount: 100,
      branch: { name: "Salmiya" },
      creator: { full_name: "Ahmad" },
      customer: { full_name: "Sara", phone: "99112233", address: "Kuwait" },
      payments: [{ method: "K-Net", amount: 60 }],
    },
    {
      invoice_number: "INV-1-11",
      status: "Unpaid",
      createdAt: "2026-05-10T10:00:00.000Z",
      total_meters: 5,
      total_amount: 50,
      branch: { name: "Salmiya" },
      creator: { full_name: "Ahmad" },
      customer: { full_name: "Noor", phone: "99445566", address: "" },
      payments: [],
    },
  ]);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const ws = wb.getWorksheet("المبيعات");
  assert.ok(ws);

  const row2 = ws.getRow(2).values;
  assert.equal(row2[3], "INV-1-10");
  assert.equal(row2[4], "مدفوعة جزئياً");
  assert.equal(row2[11], "100.000");
  assert.equal(row2[12], "60.000");
  assert.equal(row2[13], "40.000");
  assert.match(String(row2[14]), /كي نت: 60\.000/);

  const row3 = ws.getRow(3).values;
  assert.equal(row3[4], "غير مدفوعة (آجل)");
  assert.equal(row3[12], "0.000");
  assert.equal(row3[13], "50.000");
  assert.equal(row3[14], "آجل (غير مدفوع)");
});
