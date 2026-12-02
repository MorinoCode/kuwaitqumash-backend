import test, { mock } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import ExcelJS from "exceljs";
import sequelize from "../../config/database.js";
import {
  CHART_OF_ACCOUNTS,
  buildFinancialStatementsFromRawData,
  getFinancialStatements,
  resolveAccountingPeriod,
} from "./financialReports.service.js";
import { generateQaydAuditWorkbookBuffer } from "./qaydExcel.exporter.js";
import { getStatements, exportQaydExcel } from "./accounting.controller.js";
import accountingRouter from "./accounting.routes.js";
import { toFils } from "../../utils/filsMath.js";

const createMockRes = () => {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    setHeader(key, val) {
      this.headers[key.toLowerCase()] = val;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    send(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
};

test("empty dataset produces exact 15-account balanced Trial Balance and clean audit checks", () => {
  const statements = buildFinancialStatementsFromRawData(
    {},
    {
      startDate: "2026-05-01",
      endDate: "2026-05-31",
      todayKuwait: "2026-05-31",
      tenant: { name: "Al-Noor Textiles", slug: "alnoor", db_schema: "tenant_alnoor" },
    },
  );

  assert.equal(statements.trial_balance.accounts.length, 15);
  assert.deepEqual(
    statements.trial_balance.accounts.map((a) => a.code),
    CHART_OF_ACCOUNTS.map((a) => a.code),
  );
  assert.equal(statements.trial_balance.total_debit_fils, 0);
  assert.equal(statements.trial_balance.total_credit_fils, 0);
  assert.equal(statements.trial_balance.imbalance_fils, 0);
  assert.equal(statements.trial_balance.is_balanced, true);
  assert.equal(statements.income_statement.gross_margin_pct, 0);
  assert.equal(statements.balance_sheet.is_balanced, true);
  assert.equal(statements.audit_checks.length, 7);
  for (const chk of statements.audit_checks) {
    assert.equal(chk.severity, "ok");
  }
});

test("Kuwait UTC+3 boundaries, Proforma conversion dates, and status filtering work accurately", () => {
  const rawData = {
    invoices: [
      // 2026-05-09 23:59:59.999 KWT -> BEFORE 2026-05-10
      {
        id: 1,
        invoice_number: "INV-1-1",
        customer_id: 1,
        branch_id: 1,
        total_amount: "20.000",
        total_discount: "0.000",
        status: "Paid",
        created_at: "2026-05-09T20:59:59.999Z",
      },
      // 2026-05-10 00:00:00.000 KWT -> INSIDE 2026-05-10
      {
        id: 2,
        invoice_number: "INV-1-2",
        customer_id: 1,
        branch_id: 1,
        total_amount: "50.000",
        total_discount: "5.000",
        status: "Paid",
        created_at: "2026-05-09T21:00:00.000Z",
      },
      // Proforma created earlier, converted INSIDE 2026-05-10
      {
        id: 3,
        invoice_number: "INV-1-3",
        customer_id: 1,
        branch_id: 1,
        total_amount: "30.000",
        total_discount: "0.000",
        status: "Paid",
        created_at: "2026-05-01T10:00:00.000Z",
        converted_at: "2026-05-10T20:59:59.999Z",
      },
      // 2026-05-11 00:00:00.000 KWT -> AFTER 2026-05-10
      {
        id: 4,
        invoice_number: "INV-1-4",
        customer_id: 1,
        branch_id: 1,
        total_amount: "99.000",
        total_discount: "0.000",
        status: "Paid",
        created_at: "2026-05-10T21:00:00.000Z",
      },
      // Unconverted Proforma and Void must always be excluded
      {
        id: 5,
        invoice_number: "PRF-1-5",
        customer_id: 1,
        branch_id: 1,
        total_amount: "1000.000",
        total_discount: "0.000",
        status: "Proforma",
        created_at: "2026-05-10T10:00:00.000Z",
      },
      {
        id: 6,
        invoice_number: "INV-1-6",
        customer_id: 1,
        branch_id: 1,
        total_amount: "500.000",
        total_discount: "0.000",
        status: "Void",
        created_at: "2026-05-10T11:00:00.000Z",
      },
    ],
    invoice_payments: [
      { id: 1, invoice_id: 1, method: "Cash", amount: "20.000", created_at: "2026-05-09T20:59:59.999Z" },
      { id: 2, invoice_id: 2, method: "K-Net", amount: "50.000", created_at: "2026-05-09T21:00:00.000Z" },
      { id: 3, invoice_id: 3, method: "Link", amount: "30.000", created_at: "2026-05-10T20:59:59.999Z" },
      { id: 4, invoice_id: 4, method: "Cash", amount: "99.000", created_at: "2026-05-10T21:00:00.000Z" },
      { id: 5, invoice_id: 5, method: "Cash", amount: "1000.000", created_at: "2026-05-10T10:00:00.000Z" },
    ],
  };

  const statements = buildFinancialStatementsFromRawData(rawData, {
    startDate: "2026-05-10",
    endDate: "2026-05-10",
    todayKuwait: "2026-05-10",
  });

  // Only inv 2 (50+5=55) + inv 3 (30) = 85.000 KWD gross sales in period
  assert.equal(statements.income_statement.gross_sales_fils, 85000);
  assert.equal(statements.income_statement.sales_discounts_fils, 5000);
  assert.equal(statements.income_statement.net_revenue_fils, 80000);
  assert.equal(statements.income_statement.invoice_count, 2);
  assert.equal(statements.trial_balance.imbalance_fils, 0);
  assert.equal(statements.trial_balance.is_balanced, true);
  // As-of cash includes inv 1 (20 Cash) + inv 2 (50 K-Net) + inv 3 (30 Link) = 100.000
  assert.equal(statements.balance_sheet.cash_and_bank.total_fils, 100000);
});

test("complex multi-period double-entry scenario reconciles Trial Balance, Balance Sheet, AR aging, and all 7 audit checks", () => {
  const rawData = {
    customers: [
      { id: 10, full_name: "Noor Al-Sabah", phone: "99110011" },
      { id: 11, full_name: "Khaled Al-Mutairi", phone: "99220022" },
    ],
    invoices: [
      // Prior period invoice: 100.000 net, 40.000 paid before period, 60.000 paid in period -> deltaAR = -60.000
      {
        id: 101,
        invoice_number: "INV-1-101",
        customer_id: 10,
        branch_id: 1,
        total_amount: "100.000",
        total_discount: "0.000",
        status: "Paid",
        created_at: "2026-04-15T10:00:00.000Z",
      },
      // Period invoice: gross 120, disc 20, net 100, overpaid by 10 (50 Cash + 60 Cheque = 110)
      {
        id: 102,
        invoice_number: "INV-1-102",
        customer_id: 10,
        branch_id: 1,
        total_amount: "100.000",
        total_discount: "20.000",
        status: "Paid",
        created_at: "2026-05-10T10:00:00.000Z",
      },
      // Period unpaid invoice: net 75.500 (age 10 days -> bucket 0-30), also has line mismatch
      {
        id: 103,
        invoice_number: "INV-1-103",
        customer_id: 11,
        branch_id: 1,
        total_amount: "75.500",
        total_discount: "0.000",
        status: "Unpaid",
        created_at: "2026-05-21T10:00:00.000Z",
      },
      // Old unpaid invoice (120 days -> bucket 90+)
      {
        id: 104,
        invoice_number: "INV-1-104",
        customer_id: 11,
        branch_id: 1,
        total_amount: "30.000",
        total_discount: "0.000",
        status: "Unpaid",
        created_at: "2026-01-20T10:00:00.000Z",
      },
    ],
    invoice_items: [
      { id: 1, invoice_id: 101, inventory_item_id: 1, meters: 10, quantity: 1, cost_per_meter_snapshot: "4.000", total_price: "100.000" },
      { id: 2, invoice_id: 102, inventory_item_id: 2, meters: 10, quantity: 1, cost_per_meter_snapshot: "5.500", total_price: "100.000" },
      // Zero-cost sales line + mismatch (75.000 vs invoice 75.500)
      { id: 3, invoice_id: 103, inventory_item_id: 3, meters: 5, quantity: 1, cost_per_meter_snapshot: "0.000", total_price: "75.000" },
      { id: 4, invoice_id: 104, inventory_item_id: 1, meters: 3, quantity: 1, cost_per_meter_snapshot: "4.000", total_price: "30.000" },
    ],
    invoice_payments: [
      { id: 1, invoice_id: 101, method: "Cash", amount: "40.000", created_at: "2026-04-15T10:00:00.000Z" },
      { id: 2, invoice_id: 101, method: "K-Net", amount: "60.000", created_at: "2026-05-05T10:00:00.000Z" },
      { id: 3, invoice_id: 102, method: "Cash", amount: "50.000", created_at: "2026-05-10T10:00:00.000Z" },
      { id: 4, invoice_id: 102, method: "Cheque", amount: "60.000", created_at: "2026-05-10T10:05:00.000Z" },
    ],
    refunds: [
      // Completed refund with 0.005 rounding variance in refund_payments
      {
        id: 201,
        invoice_id: 102,
        refund_number: "REF-201",
        total_amount: "25.000",
        status: "Completed",
        branch_id: 1,
        created_at: "2026-05-12T12:00:00.000Z",
      },
      // Cancelled refund must be ignored
      {
        id: 202,
        invoice_id: 102,
        refund_number: "REF-202",
        total_amount: "10.000",
        status: "Cancelled",
        branch_id: 1,
        created_at: "2026-05-13T12:00:00.000Z",
      },
    ],
    refund_items: [
      {
        id: 301,
        refund_id: 201,
        invoice_item_id: 2,
        inventory_item_id: 2,
        meters: 2,
        quantity_refunded: 1,
        amount_refunded: "25.000",
        cost_per_meter_snapshot: "0.000", // tests fallback to invoice_item cost 5.500
      },
    ],
    refund_payments: [
      { id: 401, refund_id: 201, method: "Cash", amount: "25.005" },
      { id: 402, refund_id: 202, method: "Cash", amount: "10.000" },
    ],
    inventory_items: [
      { id: 1, branch_id: 1, status: "In Stock", length_m: 20, quantity: 2, cost_per_meter: "4.000", price_per_meter: "10.000" },
      { id: 2, branch_id: 1, status: "Reserved", length_m: 10, quantity: 1, cost_per_meter: "0.000", price_per_meter: "12.000" },
      { id: 3, branch_id: 1, status: "Sold", length_m: 50, quantity: 1, cost_per_meter: "8.000", price_per_meter: "15.000" },
    ],
    stock_transfers: [
      { id: 501, from_branch_id: 1, to_branch_id: 2, status: "pending" },
      { id: 502, from_branch_id: 1, to_branch_id: 2, status: "received" },
    ],
    stock_transfer_items: [
      { id: 601, transfer_id: 501, meters: 15, cost_per_meter: "3.000" },
      { id: 602, transfer_id: 502, meters: 20, cost_per_meter: "3.000" },
    ],
  };

  const s = buildFinancialStatementsFromRawData(rawData, {
    startDate: "2026-05-01",
    endDate: "2026-05-31",
    todayKuwait: "2026-05-31",
    branchId: 1,
    branchName: "Salmiya Main",
  });

  // Strict double-entry equilibrium
  assert.equal(s.trial_balance.imbalance_fils, 0);
  assert.equal(s.trial_balance.is_balanced, true);
  assert.equal(s.trial_balance.total_debit_fils, s.trial_balance.total_credit_fils);
  assert.equal(s.period_summary.proof_lhs_fils, 0);
  assert.equal(s.balance_sheet.is_balanced, true);

  // Income Statement assertions:
  // Gross = (100+20) + 75.5 = 195.500 (195500), Disc = 20.000 (20000), Returns = 25.000 (25000)
  // Net Rev = 150.500 (150500)
  assert.equal(s.income_statement.gross_sales_fils, 195500);
  assert.equal(s.income_statement.sales_discounts_fils, 20000);
  assert.equal(s.income_statement.sales_returns_fils, 25000);
  assert.equal(s.income_statement.net_revenue_fils, 150500);

  // COGS sold = 10 * 5.500 = 55.000; COGS returned = 2 * 5.500 = 11.000 -> Net COGS = 44.000
  assert.equal(s.income_statement.cogs_sold_fils, 55000);
  assert.equal(s.income_statement.cogs_returned_fils, 11000);
  assert.equal(s.income_statement.cost_of_sales_fils, 44000);
  assert.equal(s.income_statement.gross_profit_fils, 106500);
  assert.equal(s.income_statement.payment_rounding_variance_fils, 5);
  assert.equal(s.income_statement.net_operating_profit_fils, 106495);

  // Balance Sheet As-Of assertions:
  // Cash: Cash = 40 + 50 - 25.005 = 64.995; K-Net = 60.000; Cheque = 60.000 -> Total = 184.995
  assert.equal(s.balance_sheet.cash_and_bank.total_fils, 184995);
  assert.equal(s.balance_sheet.cash_and_bank.by_method.Cash.net_fils, 64995);
  assert.equal(s.balance_sheet.cash_and_bank.by_method["K-Net"].net_fils, 60000);
  assert.equal(s.balance_sheet.cash_and_bank.by_method.Cheque.net_fils, 60000);

  // AR(before) = (100 - 40) + 30 = 90.000; AR(end) = 75.500 + 30.000 = 105.500; deltaAR = +15.500
  assert.equal(s.balance_sheet.accounts_receivable.opening_fils, 90000);
  assert.equal(s.balance_sheet.accounts_receivable.total_fils, 105500);
  assert.equal(s.balance_sheet.accounts_receivable.period_delta_fils, 15500);
  assert.equal(s.balance_sheet.accounts_receivable.aging_buckets["0-30"].amount_fils, 75500);
  assert.equal(s.balance_sheet.accounts_receivable.aging_buckets["90+"].amount_fils, 30000);
  assert.equal(s.balance_sheet.accounts_receivable.open_invoices.length, 2);

  // Overpay(end) = 10.000
  assert.equal(s.balance_sheet.customer_overpayments.total_fils, 10000);

  // Inventory: On-Hand = 20*2*4 = 160.000; In-Transit = 15*3 = 45.000; Total = 205.000
  assert.equal(s.balance_sheet.inventory.on_hand_fils, 160000);
  assert.equal(s.balance_sheet.inventory.in_transit_fils, 45000);
  assert.equal(s.balance_sheet.inventory.total_fils, 205000);
  assert.equal(s.balance_sheet.inventory.zero_cost_count, 1);

  // Audit checks assertions
  const byId = Object.fromEntries(s.audit_checks.map((c) => [c.id, c]));
  assert.equal(byId.trial_balance_equilibrium.severity, "ok");
  assert.equal(byId.zero_cost_inventory.severity, "warning");
  assert.equal(byId.zero_cost_inventory.count, 1);
  assert.equal(byId.zero_cost_sales_lines.severity, "warning");
  assert.equal(byId.zero_cost_sales_lines.count, 1);
  assert.equal(byId.in_transit_stock.severity, "warning");
  assert.equal(byId.in_transit_stock.amount_fils, 45000);
  assert.equal(byId.cheques_under_collection.severity, "warning");
  assert.equal(byId.cheques_under_collection.amount_fils, 60000);
  assert.equal(byId.historical_inventory_edits.severity, "ok");
  assert.equal(byId.invoice_line_mismatch.severity, "error");
  assert.equal(byId.invoice_line_mismatch.count, 1);
});

test("historical as-of inventory reconstruction reverses post-period sales/refunds and flags post-period inventory edits", () => {
  const rawData = {
    invoices: [
      {
        id: 1,
        invoice_number: "INV-1-1",
        customer_id: 1,
        branch_id: 1,
        total_amount: "200.000",
        total_discount: "0.000",
        status: "Paid",
        created_at: "2026-05-15T10:00:00.000Z", // AFTER endDate 2026-05-10
      },
    ],
    invoice_items: [
      {
        id: 1,
        invoice_id: 1,
        inventory_item_id: 1,
        meters: 20,
        quantity: 1,
        cost_per_meter_snapshot: "6.000", // COGS_after = 120.000
        total_price: "200.000",
      },
    ],
    invoice_payments: [
      { id: 1, invoice_id: 1, method: "Cash", amount: "200.000", created_at: "2026-05-15T10:00:00.000Z" },
    ],
    refunds: [
      {
        id: 10,
        invoice_id: 1,
        total_amount: "50.000",
        status: "Completed",
        branch_id: 1,
        created_at: "2026-05-18T10:00:00.000Z", // AFTER endDate 2026-05-10
      },
    ],
    refund_items: [
      {
        id: 20,
        refund_id: 10,
        invoice_item_id: 1,
        inventory_item_id: 1,
        meters: 5,
        quantity_refunded: 1,
        amount_refunded: "50.000",
        cost_per_meter_snapshot: "6.000", // COGS_ref_after = 30.000
      },
    ],
    refund_payments: [
      { id: 30, refund_id: 10, method: "Cash", amount: "50.000" },
    ],
    inventory_items: [
      {
        id: 1,
        branch_id: 1,
        status: "In Stock",
        length_m: 100,
        quantity: 1,
        cost_per_meter: "5.000", // current = 500.000
        price_per_meter: "10.000",
        created_at: "2026-04-01T10:00:00.000Z",
        updated_at: "2026-05-16T10:00:00.000Z", // modified after 2026-05-10
      },
    ],
  };

  const s = buildFinancialStatementsFromRawData(rawData, {
    startDate: "2026-05-01",
    endDate: "2026-05-10",
    todayKuwait: "2026-05-20",
  });

  assert.equal(s.meta.is_historical_as_of, true);
  assert.equal(s.meta.valuation_method, "reconstructed_as_of");
  assert.equal(s.balance_sheet.inventory.on_hand_current_fils, 500000);
  assert.equal(s.balance_sheet.inventory.cogs_after_fils, 120000);
  assert.equal(s.balance_sheet.inventory.cogs_ref_after_fils, 30000);
  // 500 + 120 - 30 = 590.000
  assert.equal(s.balance_sheet.inventory.on_hand_fils, 590000);
  assert.equal(s.trial_balance.imbalance_fils, 0);
  assert.equal(s.trial_balance.is_balanced, true);

  const histAudit = s.audit_checks.find((c) => c.id === "historical_inventory_edits");
  assert.equal(histAudit.severity, "warning");
  assert.equal(histAudit.count, 1);
});

test("property fuzz test: Trial Balance & Balance Sheet ALWAYS balance to exact 0 fils across 150 random datasets", () => {
  const methods = ["Cash", "K-Net", "Visa/Master", "Link", "Cheque"];
  const invStatuses = ["Paid", "Partially Paid", "Unpaid", "Proforma", "Void", "Refunded", "Partially Refunded"];
  const refStatuses = ["Completed", "Pending", "Cancelled"];

  const filsToKwdStr = (f) => (f / 1000).toFixed(3);

  const datasetArb = fc.record({
    startDayOffset: fc.integer({ min: 5, max: 15 }),
    periodLength: fc.integer({ min: 0, max: 12 }),
    todayOffset: fc.integer({ min: 10, max: 35 }),
    branchFilter: fc.constantFrom(null, 1, 2),
    invoices: fc.array(
      fc.record({
        dayOffset: fc.integer({ min: 0, max: 30 }),
        convertedOffset: fc.option(fc.integer({ min: 0, max: 30 }), { nil: null }),
        branch_id: fc.constantFrom(1, 2),
        status: fc.constantFrom(...invStatuses),
        netFils: fc.integer({ min: 0, max: 500000 }),
        discountFils: fc.integer({ min: 0, max: 50000 }),
        costPerMeterFils: fc.integer({ min: 0, max: 25000 }),
        metersMilli: fc.integer({ min: 100, max: 50000 }),
        qty: fc.integer({ min: 1, max: 4 }),
        payments: fc.array(
          fc.record({
            dayOffset: fc.integer({ min: 0, max: 30 }),
            method: fc.constantFrom(...methods),
            amountFils: fc.integer({ min: 0, max: 250000 }),
          }),
          { maxLength: 3 },
        ),
        refunds: fc.array(
          fc.record({
            dayOffset: fc.integer({ min: 0, max: 30 }),
            status: fc.constantFrom(...refStatuses),
            amountFils: fc.integer({ min: 0, max: 100000 }),
            paymentMethod: fc.constantFrom(...methods),
            roundingDeltaFils: fc.integer({ min: -10, max: 10 }),
            metersMilli: fc.integer({ min: 100, max: 10000 }),
            costFils: fc.integer({ min: 0, max: 25000 }),
          }),
          { maxLength: 2 },
        ),
      }),
      { maxLength: 15 },
    ),
    inventory: fc.array(
      fc.record({
        branch_id: fc.constantFrom(1, 2),
        status: fc.constantFrom("In Stock", "Reserved", "Sold", "Out of Stock"),
        lengthMilli: fc.integer({ min: 0, max: 100000 }),
        qty: fc.integer({ min: 0, max: 5 }),
        costFils: fc.integer({ min: 0, max: 25000 }),
        updatedDayOffset: fc.integer({ min: 0, max: 32 }),
      }),
      { maxLength: 10 },
    ),
    transfers: fc.array(
      fc.record({
        from_branch_id: fc.constantFrom(1, 2),
        status: fc.constantFrom("pending", "received", "cancelled"),
        metersMilli: fc.integer({ min: 100, max: 30000 }),
        costFils: fc.integer({ min: 0, max: 20000 }),
      }),
      { maxLength: 6 },
    ),
  });

  const baseMs = Date.UTC(2026, 4, 1, 9, 0, 0);
  const toIso = (dayOffset) => new Date(baseMs + dayOffset * 86400000).toISOString();
  const toYmd = (dayOffset) => {
    const d = new Date(Date.UTC(2026, 4, 1 + dayOffset));
    return d.toISOString().slice(0, 10);
  };

  fc.assert(
    fc.property(datasetArb, (ds) => {
      const invoices = [];
      const invoice_items = [];
      const invoice_payments = [];
      const refunds = [];
      const refund_items = [];
      const refund_payments = [];

      let itemSeq = 1;
      let paySeq = 1;
      let refSeq = 1;
      let refItemSeq = 1;
      let refPaySeq = 1;

      ds.invoices.forEach((inv, idx) => {
        const invId = idx + 1;
        invoices.push({
          id: invId,
          invoice_number: `INV-${invId}`,
          customer_id: 1,
          branch_id: inv.branch_id,
          status: inv.status,
          total_amount: filsToKwdStr(inv.netFils),
          total_discount: filsToKwdStr(inv.discountFils),
          created_at: toIso(inv.dayOffset),
          converted_at:
            inv.convertedOffset !== null ? toIso(inv.convertedOffset) : null,
        });

        const invItemId = itemSeq++;
        invoice_items.push({
          id: invItemId,
          invoice_id: invId,
          inventory_item_id: 1,
          meters: (inv.metersMilli / 1000).toFixed(3),
          quantity: inv.qty,
          cost_per_meter_snapshot: filsToKwdStr(inv.costPerMeterFils),
          total_price: filsToKwdStr(inv.netFils),
        });

        for (const p of inv.payments) {
          invoice_payments.push({
            id: paySeq++,
            invoice_id: invId,
            method: p.method,
            amount: filsToKwdStr(p.amountFils),
            created_at: toIso(p.dayOffset),
          });
        }

        for (const r of inv.refunds) {
          const rId = refSeq++;
          refunds.push({
            id: rId,
            invoice_id: invId,
            branch_id: inv.branch_id,
            status: r.status,
            total_amount: filsToKwdStr(r.amountFils),
            created_at: toIso(r.dayOffset),
          });
          refund_items.push({
            id: refItemSeq++,
            refund_id: rId,
            invoice_item_id: invItemId,
            inventory_item_id: 1,
            meters: (r.metersMilli / 1000).toFixed(3),
            quantity_refunded: 1,
            amount_refunded: filsToKwdStr(r.amountFils),
            cost_per_meter_snapshot: filsToKwdStr(r.costFils),
          });
          const payAmtFils = Math.max(0, r.amountFils + r.roundingDeltaFils);
          refund_payments.push({
            id: refPaySeq++,
            refund_id: rId,
            method: r.paymentMethod,
            amount: filsToKwdStr(payAmtFils),
          });
        }
      });

      const inventory_items = ds.inventory.map((it, idx) => ({
        id: idx + 1,
        branch_id: it.branch_id,
        status: it.status,
        length_m: (it.lengthMilli / 1000).toFixed(3),
        quantity: it.qty,
        cost_per_meter: filsToKwdStr(it.costFils),
        price_per_meter: "10.000",
        created_at: toIso(0),
        updated_at: toIso(it.updatedDayOffset),
      }));

      const stock_transfers = ds.transfers.map((tr, idx) => ({
        id: idx + 1,
        from_branch_id: tr.from_branch_id,
        to_branch_id: tr.from_branch_id === 1 ? 2 : 1,
        status: tr.status,
      }));
      const stock_transfer_items = ds.transfers.map((tr, idx) => ({
        id: idx + 1,
        transfer_id: idx + 1,
        meters: (tr.metersMilli / 1000).toFixed(3),
        cost_per_meter: filsToKwdStr(tr.costFils),
      }));

      const res = buildFinancialStatementsFromRawData(
        {
          invoices,
          invoice_items,
          invoice_payments,
          refunds,
          refund_items,
          refund_payments,
          inventory_items,
          stock_transfers,
          stock_transfer_items,
        },
        {
          startDate: toYmd(ds.startDayOffset),
          endDate: toYmd(ds.startDayOffset + ds.periodLength),
          todayKuwait: toYmd(ds.todayOffset),
          branchId: ds.branchFilter,
        },
      );

      assert.equal(res.trial_balance.imbalance_fils, 0);
      assert.equal(res.trial_balance.is_balanced, true);
      assert.equal(
        res.trial_balance.total_debit_fils,
        res.trial_balance.total_credit_fils,
      );
      assert.equal(res.period_summary.proof_lhs_fils, 0);
      assert.equal(res.balance_sheet.is_balanced, true);
      assert.ok(Number.isInteger(res.trial_balance.total_debit_fils));
      assert.ok(Number.isInteger(res.trial_balance.total_credit_fils));
      assert.equal(toFils(res.trial_balance.total_debit), res.trial_balance.total_debit_fils);
    }),
    { numRuns: 150 },
  );
});

test("generateQaydAuditWorkbookBuffer produces a styled RTL 6-sheet Arabic workbook verified by ExcelJS load-back", async () => {
  const statements = buildFinancialStatementsFromRawData(
    {
      customers: [{ id: 1, full_name: "سارة الكندري", phone: "99887766" }],
      invoices: [
        {
          id: 1,
          invoice_number: "INV-1-500",
          customer_id: 1,
          branch_id: 1,
          total_amount: "150.000",
          total_discount: "10.000",
          status: "Partially Paid",
          created_at: "2026-05-10T09:00:00.000Z",
        },
      ],
      invoice_items: [
        {
          id: 1,
          invoice_id: 1,
          inventory_item_id: 1,
          meters: 15,
          quantity: 1,
          cost_per_meter_snapshot: "6.000",
          total_price: "150.000",
        },
      ],
      invoice_payments: [
        { id: 1, invoice_id: 1, method: "K-Net", amount: "100.000", created_at: "2026-05-10T09:00:00.000Z" },
      ],
      inventory_items: [
        { id: 1, branch_id: 1, status: "In Stock", length_m: 40, quantity: 1, cost_per_meter: "6.000", price_per_meter: "12.000" },
      ],
      stock_transfers: [{ id: 1, from_branch_id: 1, to_branch_id: 2, status: "pending" }],
      stock_transfer_items: [{ id: 1, transfer_id: 1, meters: 10, cost_per_meter: "5.000" }],
    },
    {
      startDate: "2026-05-01",
      endDate: "2026-05-31",
      todayKuwait: "2026-05-31",
      tenant: { name: "متجر النور للأقمشة", slug: "alnoor", db_schema: "tenant_alnoor" },
    },
  );

  const buffer = await generateQaydAuditWorkbookBuffer(statements);
  assert.ok(Buffer.isBuffer(buffer));
  assert.ok(buffer.length > 3000);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);

  const expectedSheets = [
    "ميزان المراجعة",
    "قائمة الدخل",
    "قائمة المركز المالي",
    "تفاصيل الذمم المدينة",
    "تقييم المخزون",
    "فحص التدقيق والملاحظات",
  ];
  assert.deepEqual(
    wb.worksheets.map((w) => w.name),
    expectedSheets,
  );

  for (const ws of wb.worksheets) {
    assert.equal(ws.views?.[0]?.rightToLeft, true, `Sheet ${ws.name} must be RTL`);
  }

  // 1. Trial Balance assertions
  const tbSheet = wb.getWorksheet("ميزان المراجعة");
  assert.deepEqual(tbSheet.getRow(4).values.slice(1, 7), [
    "كود الحساب",
    "اسم الحساب",
    "التصنيف",
    "مدين (د.ك)",
    "دائن (د.ك)",
    "الوسم المعياري (XBRL / IFRS)",
  ]);
  // 15 accounts -> rows 5..19, Totals -> row 20, Equilibrium -> row 21
  assert.equal(tbSheet.getRow(5).getCell(1).value, "1110");
  assert.equal(tbSheet.getRow(6).getCell(1).value, "1120");
  assert.equal(tbSheet.getRow(6).getCell(4).value, 100);
  assert.equal(tbSheet.getRow(20).getCell(4).value, statements.trial_balance.total_debit);
  assert.equal(tbSheet.getRow(20).getCell(5).value, statements.trial_balance.total_credit);
  assert.equal(tbSheet.getRow(21).getCell(3).value, "سليم");

  // 2. Income Statement assertions
  const isSheet = wb.getWorksheet("قائمة الدخل");
  const isText = [];
  isSheet.eachRow((row) => isText.push(row.values.join("|")));
  const isJoined = isText.join("\n");
  assert.match(isJoined, /ifrs-full:Revenue/);
  assert.match(isJoined, /ifrs-full:CostOfSales/);
  assert.match(isJoined, /ifrs-full:GrossProfit/);
  assert.match(isJoined, /150/); // Net Revenue 150
  assert.match(isJoined, /90/);  // COGS 90
  assert.match(isJoined, /60/);  // Gross Profit 60

  // 3. Balance Sheet assertions
  const bsSheet = wb.getWorksheet("قائمة المركز المالي");
  const bsText = [];
  bsSheet.eachRow((row) => bsText.push(row.values.join("|")));
  const bsJoined = bsText.join("\n");
  assert.match(bsJoined, /1120/);
  assert.match(bsJoined, /1210/);
  assert.match(bsJoined, /1310/);
  assert.match(bsJoined, /1320/);
  assert.match(bsJoined, /2110/);
  assert.match(bsJoined, /3900/);

  // 4. Open Receivables Sheet assertions
  const arSheet = wb.getWorksheet("تفاصيل الذمم المدينة");
  assert.equal(arSheet.getRow(5).getCell(1).value, "INV-1-500");
  assert.equal(arSheet.getRow(5).getCell(3).value, "سارة الكندري");
  assert.equal(arSheet.getRow(5).getCell(4).value, "99887766");
  assert.equal(arSheet.getRow(5).getCell(5).value, 150);
  assert.equal(arSheet.getRow(5).getCell(6).value, 100);
  assert.equal(arSheet.getRow(5).getCell(7).value, 50);

  // 5. Inventory Valuation Sheet assertions
  const invSheet = wb.getWorksheet("تقييم المخزون");
  const invText = [];
  invSheet.eachRow((row) => invText.push(row.values.join("|")));
  assert.match(invText.join("\n"), /240/); // 40m * 6 KWD = 240
  assert.match(invText.join("\n"), /50/);  // 10m * 5 KWD = 50 in transit

  // 6. Audit Checks Sheet assertions
  const auditSheet = wb.getWorksheet("فحص التدقيق والملاحظات");
  assert.equal(auditSheet.getRow(5).getCell(1).value, "trial_balance_equilibrium");
  assert.equal(auditSheet.getRow(5).getCell(2).value, "سليم");
  const transitRow = auditSheet.getRow(8);
  assert.equal(transitRow.getCell(1).value, "in_transit_stock");
  assert.equal(transitRow.getCell(2).value, "تنبيه");
});

test("accounting controller validates dates cleanly and router guards endpoints", async () => {
  // Missing dates -> 400
  const reqMissing = { query: {}, tenant: { db_schema: "t1" }, user: { role: "store_owner" } };
  const resMissing = createMockRes();
  await getStatements(reqMissing, resMissing);
  assert.equal(resMissing.statusCode, 400);

  // Invalid calendar date 2026-02-31 -> 400
  const reqInvalidCal = {
    query: { startDate: "2026-02-31", endDate: "2026-03-05" },
    tenant: { db_schema: "t1" },
    user: { role: "store_owner" },
  };
  const resInvalidCal = createMockRes();
  await getStatements(reqInvalidCal, resInvalidCal);
  assert.equal(resInvalidCal.statusCode, 400);

  // startDate > endDate -> 400
  const reqReversed = {
    query: { startDate: "2026-05-20", endDate: "2026-05-10" },
    tenant: { db_schema: "t1" },
    user: { role: "store_owner" },
  };
  const resReversed = createMockRes();
  await exportQaydExcel(reqReversed, resReversed);
  assert.equal(resReversed.statusCode, 400);

  // resolveAccountingPeriod validation
  assert.throws(
    () => resolveAccountingPeriod("not-a-date", "2026-05-10"),
    (err) => err.statusCode === 400,
  );

  // RBAC checks on getFinancialStatements
  await assert.rejects(
    () =>
      getFinancialStatements({
        schema: "tenant_demo",
        tenant: { db_schema: "tenant_demo" },
        user: { role: "sales_man", branch_id: 1 },
        startDate: "2026-05-01",
        endDate: "2026-05-10",
      }),
    (err) => err.statusCode === 403,
  );

  await assert.rejects(
    () =>
      getFinancialStatements({
        schema: "tenant_demo",
        tenant: { db_schema: "tenant_demo" },
        user: { role: "branch_manager", branch_id: null },
        startDate: "2026-05-01",
        endDate: "2026-05-10",
      }),
    (err) => err.statusCode === 403,
  );

  await assert.rejects(
    () =>
      getFinancialStatements({
        schema: "tenant_demo",
        tenant: { db_schema: "tenant_demo" },
        user: { role: "store_owner" },
        startDate: "2026-05-01",
        endDate: "2026-05-10",
        branchId: "abc",
      }),
    (err) => err.statusCode === 400,
  );

  // Route registration & middleware guard checks
  const routeLayers = accountingRouter.stack.filter((l) => l.route);
  const middlewareLayers = accountingRouter.stack.filter((l) => !l.route);
  assert.equal(middlewareLayers.length >= 3, true);
  assert.equal(routeLayers.length, 2);
  assert.ok(
    routeLayers.some((l) => l.route.path === "/statements" && l.route.methods.get),
  );
  assert.ok(
    routeLayers.some((l) => l.route.path === "/export/qayd-excel" && l.route.methods.get),
  );
});

test("getFinancialStatements enforces branch_manager scope, supports store_owner consolidated/branch queries, and feeds controller endpoints", async () => {
  const capturedCalls = [];
  const queryStub = mock.method(sequelize, "query", async (sql, opts) => {
    capturedCalls.push({ sql, replacements: opts?.replacements });
    if (sql.includes('FROM "tenant_demo".branches')) {
      const bid = opts?.replacements?.branchId;
      return bid === 999 ? [] : [{ id: bid, name: "Salmiya Branch" }];
    }
    if (sql.includes("AS sold_fils")) return [{ sold_fils: 0 }];
    if (sql.includes("AS returned_fils")) return [{ returned_fils: 0 }];
    return [];
  });

  try {
    // 1. branch_manager tries to request branchId=999 -> forced to user.branch_id=2
    const mgrRes = await getFinancialStatements({
      schema: "tenant_demo",
      tenant: { name: "Demo Store", slug: "demo", db_schema: "tenant_demo" },
      user: { role: "branch_manager", branch_id: 2 },
      startDate: "2026-05-01",
      endDate: "2026-05-31",
      branchId: 999,
    });
    assert.equal(mgrRes.meta.branch_id, 2);
    assert.equal(mgrRes.meta.scope, "branch");
    assert.equal(mgrRes.meta.branch_name, "Salmiya Branch");
    assert.ok(
      capturedCalls.every((c) => !c.replacements?.branchId || c.replacements.branchId === 2),
    );

    // 2. store_owner nonexistent branchId -> 404
    await assert.rejects(
      () =>
        getFinancialStatements({
          schema: "tenant_demo",
          tenant: { name: "Demo Store", slug: "demo", db_schema: "tenant_demo" },
          user: { role: "store_owner", branch_id: 1 },
          startDate: "2026-05-01",
          endDate: "2026-05-31",
          branchId: 999,
        }),
      (err) => err.statusCode === 404,
    );

    // 3. store_owner GET /statements happy path (consolidated)
    const reqStmt = {
      query: { startDate: "2026-05-01", endDate: "2026-05-31" },
      tenant: { name: "Demo Store", slug: "demo", db_schema: "tenant_demo" },
      user: { role: "store_owner", branch_id: 1 },
    };
    const resStmt = createMockRes();
    await getStatements(reqStmt, resStmt);
    assert.equal(resStmt.statusCode, 200);
    assert.equal(resStmt.body.success, true);
    assert.equal(resStmt.body.data.meta.scope, "consolidated");
    assert.equal(resStmt.body.data.trial_balance.is_balanced, true);

    // 4. store_owner GET /export/qayd-excel happy path
    const reqXlsx = {
      query: { startDate: "2026-05-01", endDate: "2026-05-31", branchId: "2" },
      tenant: { name: "Demo Store", slug: "demo", db_schema: "tenant_demo" },
      user: { role: "store_owner", branch_id: 1 },
    };
    const resXlsx = createMockRes();
    await exportQaydExcel(reqXlsx, resXlsx);
    assert.equal(resXlsx.statusCode, 200);
    assert.equal(
      resXlsx.headers["content-type"],
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    assert.equal(
      resXlsx.headers["content-disposition"],
      'attachment; filename="qummash-qayd-xbrl-2026-05-01_2026-05-31.xlsx"',
    );
    assert.ok(Buffer.isBuffer(resXlsx.body));

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(resXlsx.body);
    assert.equal(wb.worksheets.length, 6);
  } finally {
    queryStub.mock.restore();
  }
});
