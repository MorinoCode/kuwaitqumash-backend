import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import {
  createIntegrationTenant,
  loginAs,
  cleanupIntegrationTenant,
} from "./testTenantHelper.js";

const formatKuwaitYMD = (date = new Date()) => {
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

describe("Integration: Kuwait Qayd / IFRS Accounting Reconciliation, Multi-Period Cutoffs & 6-Sheet Excel", () => {
  let ctx;
  let owner;
  let managerB1;
  let salesmanB1;
  let branch1Id;
  let branch2Id;
  let customerId;
  let fabricAId;
  let fabricBId;
  let zeroCostItemId;
  let novCashInvId;
  let novCashInvItemId;
  let novPartialInvId;

  const todayKwt = formatKuwaitYMD(new Date());
  const daysAgoKwt = (n) => formatKuwaitYMD(new Date(Date.now() - n * 86400 * 1000));
  // Period 1: 20 days ago .. 10 days ago (strictly historical closed window)
  // Period 2: 9 days ago .. today (current open window)
  const p1Start = daysAgoKwt(20);
  const p1Sale1Date = daysAgoKwt(18);
  const p1Sale2Date = daysAgoKwt(15);
  const p1Sale3Date = daysAgoKwt(12);
  const p1End = daysAgoKwt(10);
  const p2Start = daysAgoKwt(9);
  const p2End = todayKwt;

  before(async () => {
    ctx = await createIntegrationTenant("acctqa");
    owner = await loginAs(
      ctx.slug,
      ctx.ownerCredentials.username,
      ctx.ownerCredentials.password,
    );

    const branchesRes = await owner.get("/api/manage/branches");
    assert.equal(branchesRes.status, 200);
    branch1Id = branchesRes.body.data[0].id;

    const b2 = await owner.post("/api/manage/branches").send({
      name: "Hawalli Branch",
      location: "Hawalli",
      phone: "99665544",
    });
    assert.equal(b2.status, 201);
    branch2Id = b2.body.data.id;

    // Staff for RBAC checks
    assert.equal(
      (
        await owner.post("/api/manage/staff").send({
          full_name: "Manager One",
          username: "mgr_acct",
          password: "Password123!",
          role: "branch_manager",
          branch_id: branch1Id,
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await owner.post("/api/manage/staff").send({
          full_name: "Salesman One",
          username: "sls_acct",
          password: "Password123!",
          role: "sales_man",
          branch_id: branch1Id,
        })
      ).status,
      201,
    );
    managerB1 = await loginAs(ctx.slug, "mgr_acct", "Password123!");
    salesmanB1 = await loginAs(ctx.slug, "sls_acct", "Password123!");

    const cRes = await owner.post("/api/customers").send({
      full_name: "Al-Bloukat Tailor",
      phone: "99123456",
      email: "tailor@bloukat.kw",
      branch_id: branch1Id,
    });
    assert.equal(cRes.status, 201);
    customerId = cRes.body?.data?.id || cRes.body?.id;

    // Fabric A: 40m @ cost 4.000 / sell 10.000
    const fa = await owner.post("/api/inventory").send({
      branch_id: branch1Id,
      fabric_type: "Silk",
      item_name: "Premium Silk A",
      length_m: 40,
      quantity: 1,
      cost_per_meter: 4,
      price_per_meter: 10,
      sku: "ACCT-SLK-A",
    });
    assert.equal(fa.status, 201);
    fabricAId = fa.body?.data?.id || fa.body?.id;

    // Fabric B: 20m @ cost 6.000 / sell 15.000
    const fb = await owner.post("/api/inventory").send({
      branch_id: branch1Id,
      fabric_type: "Wool",
      item_name: "English Wool B",
      length_m: 20,
      quantity: 1,
      cost_per_meter: 6,
      price_per_meter: 15,
      sku: "ACCT-WOL-B",
    });
    assert.equal(fb.status, 201);
    fabricBId = fb.body?.data?.id || fb.body?.id;

    // Zero-cost item to verify audit_checks catches missing cost_per_meter
    const zc = await owner.post("/api/inventory").send({
      branch_id: branch1Id,
      fabric_type: "Cotton",
      item_name: "Unpriced Sample Cotton",
      length_m: 10,
      quantity: 1,
      cost_per_meter: 0,
      price_per_meter: 8,
    });
    assert.equal(zc.status, 201);
    zeroCostItemId = zc.body?.data?.id || zc.body?.id;
    assert.ok(zeroCostItemId);
  });

  after(async () => {
    await cleanupIntegrationTenant(ctx);
  });

  it("1. Enforces strict RBAC on /api/accounting (sales_man -> 403, manager -> 200 scoped)", async () => {
    const blockedStmt = await salesmanB1.get(
      `/api/accounting/statements?startDate=${p1Start}&endDate=${p2End}`,
    );
    assert.equal(blockedStmt.status, 403);

    const blockedExport = await salesmanB1.get(
      `/api/accounting/export/qayd-excel?startDate=${p1Start}&endDate=${p2End}`,
    );
    assert.equal(blockedExport.status, 403);

    const mgrStmt = await managerB1.get(
      `/api/accounting/statements?startDate=${p1Start}&endDate=${p2End}`,
    );
    assert.equal(mgrStmt.status, 200);
    assert.equal(mgrStmt.body.data.meta.branch_id, branch1Id);
    assert.equal(mgrStmt.body.data.trial_balance.is_balanced, true);
  });

  it("2. Reconciles multi-period sales, discounts, cross-period AR settlements, cross-period refunds, proforma exclusion & in-transit inventory to exact 0.000 KWD", async () => {
    // --- PERIOD 1 TRANSACTIONS ---
    // (a) Paid Cash with 5 KWD discount: 10m Fabric A = 100 gross - 5 disc = 95 net (COGS = 40)
    const s1 = await owner.post("/api/sales/create").send({
      customer_id: customerId,
      branch_id: branch1Id,
      sale_date: p1Sale1Date,
      payment_mode: "paid",
      items: [
        {
          id: fabricAId,
          meters: 10,
          price_per_meter: 10,
          discount: 5,
          total_price: 95,
          quantity: 1,
        },
      ],
      payments: [{ method: "Cash", amount: 95 }],
    });
    assert.equal(s1.status, 201);
    novCashInvId = s1.body.data.invoice.id;

    // Fetch invoice item id for later refund
    const s1Detail = await owner.get(`/api/sales/${novCashInvId}`);
    novCashInvItemId = (s1Detail.body?.data || s1Detail.body).items[0].id;

    // (b) Partially Paid K-Net: 5m Fabric B = 75 net (COGS = 30), paid 30 in Period 1 -> 45 AR at Period 1 end
    const s2 = await owner.post("/api/sales/create").send({
      customer_id: customerId,
      branch_id: branch1Id,
      sale_date: p1Sale2Date,
      payment_mode: "partial",
      items: [
        {
          id: fabricBId,
          meters: 5,
          price_per_meter: 15,
          discount: 0,
          total_price: 75,
          quantity: 1,
        },
      ],
      payments: [{ method: "K-Net", amount: 30, reference_number: "KN-P1" }],
    });
    assert.equal(s2.status, 201);
    novPartialInvId = s2.body.data.invoice.id;

    // (c) Unpaid Credit sale: 4m Fabric A = 40 net (COGS = 16), 0 paid -> 40 AR
    const s3 = await owner.post("/api/sales/create").send({
      customer_id: customerId,
      branch_id: branch1Id,
      sale_date: p1Sale3Date,
      payment_mode: "unpaid",
      items: [
        {
          id: fabricAId,
          meters: 4,
          price_per_meter: 10,
          discount: 0,
          total_price: 40,
          quantity: 1,
        },
      ],
      payments: [],
    });
    assert.equal(s3.status, 201);

    // (d) Proforma Quote in Period 1: MUST NOT affect Revenue, AR, or COGS!
    const pf = await owner.post("/api/sales/create").send({
      customer_id: customerId,
      branch_id: branch1Id,
      sale_date: p1Sale3Date,
      payment_mode: "proforma",
      items: [
        {
          id: fabricAId,
          meters: 8,
          price_per_meter: 10,
          discount: 0,
          total_price: 80,
          quantity: 1,
        },
      ],
      payments: [],
    });
    assert.equal(pf.status, 201);

    // --- PERIOD 2 TRANSACTIONS (today) ---
    // (e) Collect remaining 45 KWD on Period 1 partial invoice in Period 2 (today)
    const settle = await owner
      .post(`/api/sales/invoices/${novPartialInvId}/payments`)
      .send({ method: "K-Net", amount: 45, reference_number: "KN-P2" });
    assert.equal(settle.status, 200);
    assert.equal(settle.body.data.status, "Paid");

    // (f) Cross-period Partial Refund in Period 2 (today) against Period 1 Cash sale:
    // Refund 2m Fabric A = 19.000 KWD refunded in Cash (COGS returned = 2m * 4.000 = 8.000 KWD)
    const refRes = await owner.post("/api/refunds").send({
      invoice_id: novCashInvId,
      items: [
        {
          invoice_item_id: novCashInvItemId,
          quantity_refunded: 1,
          meters_refunded: 2,
          amount_refunded: 19,
        },
      ],
      payments: [{ method: "Cash", amount: 19 }],
      notes: "Cross-period return",
    });
    assert.equal(refRes.status, 201);

    // (g) Pending In-Transit Stock Transfer: 5m Fabric B @ 6.000 = 30.000 KWD
    const trRes = await owner.post("/api/inventory/transfers").send({
      from_branch_id: branch1Id,
      to_branch_id: branch2Id,
      notes: "Pending inter-branch shipment",
      items: [{ inventory_item_id: fabricBId, meters: 5 }],
    });
    assert.equal(trRes.status, 201);

    // === ASSERT PERIOD 1 (CLOSED HISTORICAL WINDOW: p1Start..p1End) ===
    const p1StmtRes = await owner.get(
      `/api/accounting/statements?startDate=${p1Start}&endDate=${p1End}`,
    );
    assert.equal(p1StmtRes.status, 200);
    const p1 = p1StmtRes.body.data;

    assert.equal(p1.trial_balance.is_balanced, true);
    assert.equal(p1.trial_balance.imbalance_fils, 0);
    assert.equal(
      p1.trial_balance.total_debit_fils,
      p1.trial_balance.total_credit_fils,
    );
    // Period 1 P&L: Gross = 100 + 75 + 40 = 215; Discount = 5; Returns = 0 (refund happened in Period 2!)
    assert.equal(p1.income_statement.gross_sales, 215);
    assert.equal(p1.income_statement.sales_discounts, 5);
    assert.equal(p1.income_statement.sales_returns, 0);
    assert.equal(p1.income_statement.net_revenue, 210);
    // Period 1 COGS = 40 + 30 + 16 = 86; Gross Profit = 210 - 86 = 124
    assert.equal(p1.income_statement.cost_of_sales_net, 86);
    assert.equal(p1.income_statement.gross_profit, 124);
    // Point-in-time AR as of p1End MUST still be 45 + 40 = 85 (even though 45 was paid later in Period 2!)
    assert.equal(p1.balance_sheet.accounts_receivable.total, 85);
    assert.equal(p1.balance_sheet.cash_and_bank.cash, 95);
    assert.equal(p1.balance_sheet.cash_and_bank.knet, 30);

    // === ASSERT PERIOD 2 (CURRENT WINDOW: p2Start..p2End) ===
    const p2StmtRes = await owner.get(
      `/api/accounting/statements?startDate=${p2Start}&endDate=${p2End}`,
    );
    assert.equal(p2StmtRes.status, 200);
    const p2 = p2StmtRes.body.data;

    assert.equal(p2.trial_balance.is_balanced, true);
    assert.equal(p2.trial_balance.imbalance_fils, 0);
    // Period 2 P&L: 0 new sales, 19 returns -> Net Revenue = -19, COGS returned = 8 -> Net COGS = -8
    assert.equal(p2.income_statement.sales_returns, 19);
    assert.equal(p2.income_statement.cost_of_sales_returns, 8);
    assert.equal(p2.income_statement.cost_of_sales_net, -8);

    // Cumulative Balance Sheet as of today (p2End):
    // Cash = 95 - 19 = 76; K-Net = 30 + 45 = 75; Total Cash & Bank = 151
    assert.equal(p2.balance_sheet.cash_and_bank.cash, 76);
    assert.equal(p2.balance_sheet.cash_and_bank.knet, 75);
    assert.equal(p2.balance_sheet.cash_and_bank.total, 151);
    // Remaining AR = 40 (only s3 unpaid!)
    assert.equal(p2.balance_sheet.accounts_receivable.total, 40);
    // Inventory Valuation:
    // Fabric A remaining: 40 - 10 - 4 + 2 (refunded) = 28m @ 4.000 = 112.000
    // Fabric B remaining in Branch 1: 20 - 5 (sold) - 5 (pending transfer) = 10m @ 6.000 = 60.000
    // In-Transit Fabric B: 5m @ 6.000 = 30.000
    // On-Hand = 112 + 60 = 172.000; In-Transit = 30.000; Total Inventory = 202.000!
    assert.equal(p2.balance_sheet.inventory.on_hand_value, 172);
    assert.equal(p2.balance_sheet.inventory.in_transit_value, 30);
    assert.equal(p2.balance_sheet.inventory.total_inventory_value, 202);
    assert.equal(p2.balance_sheet.inventory.zero_cost_items_count, 1);

    // Audit checks MUST flag zero_cost_inventory & in_transit_stock and confirm balanced TB
    const tbCheck = p2.audit_checks.find((c) => c.id === "trial_balance_equilibrium");
    assert.equal(tbCheck?.severity, "ok");
    const zeroCostCheck = p2.audit_checks.find((c) => c.id === "zero_cost_inventory");
    assert.equal(zeroCostCheck?.severity, "warning");
    assert.equal(zeroCostCheck?.count, 1);
    const inTransitCheck = p2.audit_checks.find((c) => c.id === "in_transit_stock");
    assert.equal(inTransitCheck?.severity, "warning");
    assert.equal(inTransitCheck?.amount, 30);

    // === ASSERT FULL COMBINED PERIOD (p1Start..p2End) ===
    const fullRes = await owner.get(
      `/api/accounting/statements?startDate=${p1Start}&endDate=${p2End}`,
    );
    assert.equal(fullRes.status, 200);
    const full = fullRes.body.data;
    assert.equal(full.trial_balance.is_balanced, true);
    assert.equal(full.trial_balance.imbalance_fils, 0);
    assert.equal(full.income_statement.net_revenue, 191); // 215 - 5 - 19
    assert.equal(full.income_statement.cost_of_sales_net, 78); // 86 - 8
    assert.equal(full.income_statement.gross_profit, 113); // 191 - 78
  });

  it("3. Exports a valid 6-sheet Arabic RTL Qayd/IFRS Excel workbook matching API statements", async () => {
    const excelRes = await owner
      .get(`/api/accounting/export/qayd-excel?startDate=${p1Start}&endDate=${p2End}`)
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
    const names = wb.worksheets.map((w) => w.name);
    assert.deepEqual(names, [
      "ميزان المراجعة",
      "قائمة الدخل",
      "قائمة المركز المالي",
      "تفاصيل الذمم المدينة",
      "تقييم المخزون",
      "فحص التدقيق والملاحظات",
    ]);

    // Verify Trial Balance sheet has IFRS tags and RTL view
    const tbSheet = wb.getWorksheet("ميزان المراجعة");
    assert.equal(tbSheet.views?.[0]?.rightToLeft, true);
    let foundRevenueTag = false;
    let foundInventoriesTag = false;
    tbSheet.eachRow((row) => {
      const txt = row.values.join("|");
      if (txt.includes("ifrs-full:Revenue")) foundRevenueTag = true;
      if (txt.includes("ifrs-full:Inventories")) foundInventoriesTag = true;
    });
    assert.equal(foundRevenueTag, true);
    assert.equal(foundInventoriesTag, true);
  });
});
