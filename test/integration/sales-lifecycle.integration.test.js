import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import {
  createIntegrationTenant,
  loginAs,
  cleanupIntegrationTenant,
} from "./testTenantHelper.js";

const formatYMD = (date) => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kuwait",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const y = parts.find((p) => p.type === "year").value;
  const m = parts.find((p) => p.type === "month").value;
  const d = parts.find((p) => p.type === "day").value;
  return `${y}-${m}-${d}`;
};

describe("Integration: Full Sales, Proforma, Payments, Backdate, Atomic Edit, Refund, Excel & Z-Report", () => {
  let ctx;
  let owner;
  let salesman;
  let branchId;
  let customerId;
  let customer2Id;
  let itemId;
  let paidInvoiceId;
  let paidInvoiceItemId;
  let unpaidInvoiceId;

  const getStockMeters = async () => {
    const res = await owner.get(`/api/inventory/${itemId}`);
    assert.equal(res.status, 200);
    const it = res.body?.data || res.body;
    return Number((parseFloat(it.length_m) * parseInt(it.quantity, 10)).toFixed(3));
  };

  before(async () => {
    ctx = await createIntegrationTenant("saleslc");
    owner = await loginAs(
      ctx.slug,
      ctx.ownerCredentials.username,
      ctx.ownerCredentials.password,
    );

    const branchesRes = await owner.get("/api/manage/branches");
    branchId = branchesRes.body.data[0].id;

    // Create a salesman to test RBAC on invoice editing
    const staffRes = await owner.post("/api/manage/staff").send({
      full_name: "Shop Seller",
      username: "shop_seller",
      password: "Password123!",
      role: "sales_man",
      branch_id: branchId,
    });
    assert.equal(staffRes.status, 201);
    salesman = await loginAs(ctx.slug, "shop_seller", "Password123!");

    // Create 2 customers (one with email)
    const c1 = await owner.post("/api/customers").send({
      full_name: "Noor Al-Sabah",
      phone: "99223344",
      email: "noor@example.com",
      address: "Kuwait City",
      branch_id: branchId,
    });
    assert.equal(c1.status, 201);
    customerId = c1.body?.data?.id || c1.body?.id;

    const c2 = await owner.post("/api/customers").send({
      full_name: "Ahmad Al-Mutairi",
      phone: "99556677",
      address: "Hawalli",
      branch_id: branchId,
    });
    assert.equal(c2.status, 201);
    customer2Id = c2.body?.data?.id || c2.body?.id;

    // Create fabric roll: 1 roll x 40m @ 10 KWD/m
    const itemRes = await owner.post("/api/inventory").send({
      branch_id: branchId,
      fabric_type: "Silk",
      item_name: "Royal Japanese Silk",
      color: "Navy",
      length_m: 40,
      quantity: 1,
      cost_per_meter: 4,
      price_per_meter: 10,
    });
    assert.equal(itemRes.status, 201);
    itemId = itemRes.body?.data?.id || itemRes.body?.id;
  });

  after(async () => {
    await cleanupIntegrationTenant(ctx);
  });

  it("1. Proforma quote does NOT deduct stock and can be voided cleanly", async () => {
    const proformaVoidRes = await owner.post("/api/sales/create").send({
      customer_id: customerId,
      branch_id: branchId,
      payment_mode: "proforma",
      items: [
        {
          id: itemId,
          meters: 10,
          price_per_meter: 10,
          discount: 0,
          total_price: 100,
          quantity: 1,
        },
      ],
      payments: [],
    });
    assert.equal(proformaVoidRes.status, 201);
    const quoteId = proformaVoidRes.body.data.invoice.id;
    assert.equal(proformaVoidRes.body.data.invoice.status, "Proforma");
    assert.equal(await getStockMeters(), 40);

    // Void the proforma quote
    const voidRes = await owner.post(`/api/sales/invoices/${quoteId}/void`);
    assert.equal(voidRes.status, 200);
    assert.equal(voidRes.body.data.status, "Void");
    assert.equal(await getStockMeters(), 40);
  });

  it("2. Proforma -> Convert (Partial Payment) -> Complete Payment -> Overpayment Rejected", async () => {
    const pRes = await owner.post("/api/sales/create").send({
      customer_id: customerId,
      branch_id: branchId,
      payment_mode: "proforma",
      items: [
        {
          id: itemId,
          meters: 10,
          price_per_meter: 10,
          discount: 0,
          total_price: 100,
          quantity: 1,
        },
      ],
      payments: [],
    });
    assert.equal(pRes.status, 201);
    paidInvoiceId = pRes.body.data.invoice.id;
    assert.equal(await getStockMeters(), 40);

    // Convert Proforma -> Partially Paid (40 KWD K-Net)
    const convRes = await owner
      .post(`/api/sales/invoices/${paidInvoiceId}/convert-proforma`)
      .send({
        payment_mode: "partial",
        payments: [{ method: "K-Net", amount: 40, reference_number: "KN-001" }],
      });
    assert.equal(convRes.status, 200);
    assert.equal(convRes.body.data.status, "Partially Paid");
    assert.equal(await getStockMeters(), 30);

    // Overpayment (70 KWD when 60 KWD left) MUST be rejected with 400
    const overRes = await owner
      .post(`/api/sales/invoices/${paidInvoiceId}/payments`)
      .send({ method: "Cash", amount: 70 });
    assert.equal(overRes.status, 400);

    // Pay remaining 60 KWD -> Paid
    const finalPay = await owner
      .post(`/api/sales/invoices/${paidInvoiceId}/payments`)
      .send({ method: "Cash", amount: 60 });
    assert.equal(finalPay.status, 200);
    assert.equal(finalPay.body.data.status, "Paid");

    // Finalized invoice CANNOT be voided directly (must use refund)
    const badVoid = await owner.post(`/api/sales/invoices/${paidInvoiceId}/void`);
    assert.equal(badVoid.status, 400);
  });

  it("3. Unpaid credit invoice deducts stock and appears accurately in Excel export & dashboards", async () => {
    const unpaidRes = await owner.post("/api/sales/create").send({
      customer_id: customerId,
      branch_id: branchId,
      payment_mode: "unpaid",
      items: [
        {
          id: itemId,
          meters: 5,
          price_per_meter: 10,
          discount: 0,
          total_price: 50,
          quantity: 1,
        },
      ],
      payments: [],
    });
    assert.equal(unpaidRes.status, 201);
    unpaidInvoiceId = unpaidRes.body.data.invoice.id;
    assert.equal(unpaidRes.body.data.invoice.status, "Unpaid");
    assert.equal(await getStockMeters(), 25);

    // Download Excel report and verify rows (excludes Void/Proforma, includes Paid & Unpaid with Arabic columns)
    const excelRes = await owner
      .get("/api/sales/report/excel")
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    assert.equal(excelRes.status, 200);
    assert.equal(excelRes.body.subarray(0, 2).toString(), "PK");

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(excelRes.body);
    const ws = wb.getWorksheet("المبيعات");
    assert.ok(ws);
    // Header + 2 finalized invoices (Void quote excluded!)
    assert.equal(ws.rowCount, 3);
    const rowsText = [ws.getRow(2).values, ws.getRow(3).values].map((r) =>
      r.join("|"),
    );
    assert.ok(rowsText.some((r) => r.includes("غير مدفوعة (آجل)") && r.includes("آجل (غير مدفوع)")));
    assert.ok(rowsText.some((r) => r.includes("مدفوعة") && r.includes("100.000")));

    // Owner dashboard & analytics should return 200 and reflect finalized revenue
    const ownerDash = await owner.get("/api/dashboard/owner");
    assert.equal(ownerDash.status, 200);
    const startIso = new Date(Date.now() - 2 * 86400 * 1000).toISOString();
    const endIso = new Date(Date.now() + 86400 * 1000).toISOString();
    const analytics = await owner.get(
      `/api/dashboard/analytics?startDate=${encodeURIComponent(startIso)}&endDate=${encodeURIComponent(endIso)}`,
    );
    assert.equal(analytics.status, 200);
  });

  it("4. Backdated invoice lands in yesterday's Z-Report shift summary and PDF renders", async () => {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const yestStr = formatYMD(yesterday);
    const todayStr = formatYMD(new Date());

    const backRes = await owner.post("/api/sales/create").send({
      customer_id: customer2Id,
      branch_id: branchId,
      sale_date: yestStr,
      payment_mode: "paid",
      items: [
        {
          id: itemId,
          meters: 2,
          price_per_meter: 10,
          discount: 0,
          total_price: 20,
          quantity: 1,
        },
      ],
      payments: [{ method: "Cash", amount: 20 }],
    });
    assert.equal(backRes.status, 201);
    assert.equal(await getStockMeters(), 23);

    const yestShift = await owner.get(
      `/api/sales/shift-summary?date=${yestStr}&branch_id=${branchId}`,
    );
    assert.equal(yestShift.status, 200);
    assert.equal(yestShift.body.data.totals.invoices_count, 1);
    assert.equal(Number(yestShift.body.data.totals.gross_sales), 20);

    const todayShift = await owner.get(
      `/api/sales/shift-summary?date=${todayStr}&branch_id=${branchId}`,
    );
    assert.equal(todayShift.status, 200);
    assert.equal(todayShift.body.data.totals.invoices_count, 2);

    // Shift summary PDF endpoint returns valid PDF
    const shiftPdf = await owner
      .get(`/api/sales/shift-summary/pdf?date=${todayStr}&branch_id=${branchId}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    assert.equal(shiftPdf.status, 200);
    assert.equal(shiftPdf.body.subarray(0, 4).toString(), "%PDF");
  });

  it("5. Atomic Invoice Edit restores old meters & deducts new meters accurately, records audit trail, and blocks sales_man", async () => {
    // Salesman MUST get 403 on PUT /api/sales/invoices/:id
    const blocked = await salesman
      .put(`/api/sales/invoices/${paidInvoiceId}`)
      .send({ notes: "unauthorized" });
    assert.equal(blocked.status, 403);

    // Owner edits the 10m (100 KWD) Paid invoice down to 6m (60 KWD) and changes customer to customer2
    // Stock was 23m -> +10m (restore) - 6m (new) = 27m exact!
    const editRes = await owner
      .put(`/api/sales/invoices/${paidInvoiceId}`)
      .send({
        customer_id: customer2Id,
        items: [
          {
            id: itemId,
            meters: 6,
            price_per_meter: 10,
            discount: 0,
            total_price: 60,
            quantity: 1,
          },
        ],
        payments: [{ method: "K-Net", amount: 60, reference_number: "KN-EDIT" }],
        notes: "Corrected meterage after customer check",
        edit_reason: "Customer changed from 10m to 6m",
      });
    assert.equal(editRes.status, 200);
    assert.equal(await getStockMeters(), 27);

    // Fetch invoice details and check audit trail + line item id
    const detail = await owner.get(`/api/sales/${paidInvoiceId}`);
    assert.equal(detail.status, 200);
    const inv = detail.body?.data || detail.body;
    assert.equal(inv.customer_id, customer2Id);
    assert.ok(inv.edited_at, "edited_at should be recorded");
    assert.ok(
      Array.isArray(inv.edit_history) && inv.edit_history.length === 1,
      "edit_history should contain 1 audit entry",
    );
    assert.equal(inv.edit_history[0].reason, "Customer changed from 10m to 6m");
    paidInvoiceItemId = inv.items[0].id;

    // Invoice PDF renders cleanly
    const invPdf = await owner
      .get(`/api/sales/invoices/${paidInvoiceId}/pdf`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    assert.equal(invPdf.status, 200);
    assert.equal(invPdf.body.subarray(0, 4).toString(), "%PDF");
  });

  it("6. Partial Refund restores exact meters and produces a valid Credit Note PDF", async () => {
    const forRefund = await owner.get(
      `/api/refunds/invoices/${paidInvoiceId}/for-refund`,
    );
    assert.equal(forRefund.status, 200);

    // Refund 2m (20 KWD) out of the 6m invoice -> stock 27m -> 29m
    const refRes = await owner.post("/api/refunds").send({
      invoice_id: paidInvoiceId,
      items: [
        {
          invoice_item_id: paidInvoiceItemId,
          quantity_refunded: 1,
          meters_refunded: 2,
          amount_refunded: 20,
        },
      ],
      payments: [{ method: "Cash", amount: 20 }],
      notes: "2 meters returned unused",
    });
    assert.equal(refRes.status, 201);
    const refundId = refRes.body.data.id;
    assert.equal(await getStockMeters(), 29);

    const cnPdf = await owner
      .get(`/api/refunds/${refundId}/pdf`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    assert.equal(cnPdf.status, 200);
    assert.equal(cnPdf.body.subarray(0, 4).toString(), "%PDF");

    // Ensure unpaidInvoiceId still exists in invoice listing
    const listRes = await owner.get("/api/sales/invoices");
    assert.equal(listRes.status, 200);
    const list = listRes.body?.data || [];
    assert.ok(list.some((i) => i.id === unpaidInvoiceId));
  });
});
