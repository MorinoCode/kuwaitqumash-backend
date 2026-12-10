import ExcelJS from "exceljs";
import { fromFils, toFils } from "../../utils/filsMath.js";

const KWD_NUM_FMT = "#,##0.000";
const INT_NUM_FMT = "#,##0";
const PCT_NUM_FMT = '0.00"%"';

const HEADER_FILL = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FF1E3A5F" },
};
const BANNER_FILL = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FF0F172A" },
};
const SUBHEADER_FILL = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FFF1F5F9" },
};
const TOTAL_FILL = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FFE2E8F0" },
};
const SECTION_FILL = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FFEFF6FF" },
};

const SEVERITY_STYLE = {
  ok: { label_ar: "سليم", fg: "FFDCFCE7", text: "FF166534" },
  warning: { label_ar: "تنبيه", fg: "FFFEF3C7", text: "FF92400E" },
  error: { label_ar: "خطأ", fg: "FFFEE2E2", text: "FF991B1B" },
};

const THIN_BORDER = {
  top: { style: "thin", color: { argb: "FFCBD5E1" } },
  left: { style: "thin", color: { argb: "FFCBD5E1" } },
  bottom: { style: "thin", color: { argb: "FFCBD5E1" } },
  right: { style: "thin", color: { argb: "FFCBD5E1" } },
};

const DOUBLE_BOTTOM_BORDER = {
  top: { style: "thin", color: { argb: "FF64748B" } },
  left: { style: "thin", color: { argb: "FFCBD5E1" } },
  bottom: { style: "double", color: { argb: "FF0F172A" } },
  right: { style: "thin", color: { argb: "FFCBD5E1" } },
};

const applyRowBorders = (row, colCount, border = THIN_BORDER) => {
  for (let c = 1; c <= colCount; c += 1) {
    row.getCell(c).border = border;
  }
};

const initRtlSheet = (workbook, name, columns, titleText, meta) => {
  const ws = workbook.addWorksheet(name, {
    views: [{ rightToLeft: true }],
  });

  ws.columns = columns.map((col) => ({
    key: col.key,
    width: col.width,
  }));

  const colCount = columns.length;
  const storeName = meta?.tenant_name || "Qummash Store";
  const periodLabel = `الفترة: من ${meta?.start_date || "-"} إلى ${meta?.end_date || "-"} | النطاق: ${meta?.branch_name || "-"} | العملة: د.ك (KWD)`;

  const titleRow = ws.addRow([`${storeName} — ${titleText}`]);
  ws.mergeCells(1, 1, 1, colCount);
  titleRow.height = 28;
  titleRow.getCell(1).fill = BANNER_FILL;
  titleRow.getCell(1).font = { bold: true, size: 13, color: { argb: "FFFFFFFF" } };
  titleRow.getCell(1).alignment = { horizontal: "right", vertical: "middle" };

  const subRow = ws.addRow([periodLabel]);
  ws.mergeCells(2, 1, 2, colCount);
  subRow.height = 22;
  subRow.getCell(1).fill = SUBHEADER_FILL;
  subRow.getCell(1).font = { size: 10, color: { argb: "FF334155" } };
  subRow.getCell(1).alignment = { horizontal: "right", vertical: "middle" };

  ws.addRow([]);

  const headerRow = ws.addRow(columns.map((c) => c.header));
  headerRow.height = 24;
  for (let c = 1; c <= colCount; c += 1) {
    const cell = headerRow.getCell(c);
    cell.fill = HEADER_FILL;
    cell.font = { bold: true, size: 11, color: { argb: "FFFFFFFF" } };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    cell.border = THIN_BORDER;
  }

  return ws;
};

const styleDataRow = (row, columns, { bold = false, fill = null, doubleBottom = false } = {}) => {
  row.height = 21;
  columns.forEach((col, idx) => {
    const cell = row.getCell(idx + 1);
    if (fill) cell.fill = fill;
    cell.font = {
      bold,
      size: 10.5,
      color: { argb: "FF0F172A" },
    };
    if (col.numFmt) {
      cell.numFmt = col.numFmt;
    }
    cell.alignment = {
      horizontal: col.align || "right",
      vertical: "middle",
      wrapText: Boolean(col.wrapText),
    };
  });
  applyRowBorders(
    row,
    columns.length,
    doubleBottom ? DOUBLE_BOTTOM_BORDER : THIN_BORDER,
  );
};

const addTrialBalanceSheet = (workbook, statements) => {
  const { meta, trial_balance: tb } = statements;
  const cols = [
    { key: "code", header: "كود الحساب", width: 15, align: "center" },
    { key: "name", header: "اسم الحساب", width: 42, align: "right" },
    { key: "category", header: "التصنيف", width: 22, align: "center" },
    { key: "debit", header: "مدين (د.ك)", width: 18, align: "right", numFmt: KWD_NUM_FMT },
    { key: "credit", header: "دائن (د.ك)", width: 18, align: "right", numFmt: KWD_NUM_FMT },
    { key: "xbrl", header: "الوسم المعياري (XBRL / IFRS)", width: 38, align: "left" },
  ];

  const ws = initRtlSheet(
    workbook,
    "ميزان المراجعة",
    cols,
    "ميزان المراجعة (Trial Balance — Qayd / IFRS)",
    meta,
  );

  for (const acct of tb.accounts || []) {
    const row = ws.addRow({
      code: acct.code,
      name: `${acct.name_ar} (${acct.name_en})`,
      category: acct.category_ar || acct.category,
      debit: acct.debit,
      credit: acct.credit,
      xbrl: acct.xbrl_tag,
    });
    styleDataRow(row, cols);
  }

  const totalRow = ws.addRow({
    code: "—",
    name: "الإجمالي (Total)",
    category: "—",
    debit: tb.total_debit,
    credit: tb.total_credit,
    xbrl: tb.is_balanced ? "متوازن (Equilibrium Verified)" : "غير متوازن",
  });
  styleDataRow(totalRow, cols, {
    bold: true,
    fill: TOTAL_FILL,
    doubleBottom: true,
  });

  const eqStyle = tb.is_balanced ? SEVERITY_STYLE.ok : SEVERITY_STYLE.error;
  const eqRow = ws.addRow({
    code: "CHK",
    name: "فحص التوازن المحاسبي (Equilibrium Check)",
    category: eqStyle.label_ar,
    debit: tb.imbalance,
    credit: 0,
    xbrl: tb.is_balanced
      ? "متوازن: إجمالي المدين = إجمالي الدائن (الفرق 0.000 د.ك)"
      : `فرق التوازن: ${fromFils(tb.imbalance_fils).toFixed(3)} د.ك`,
  });
  styleDataRow(eqRow, cols, {
    bold: true,
    fill: { type: "pattern", pattern: "solid", fgColor: { argb: eqStyle.fg } },
  });
  eqRow.getCell(3).font = { bold: true, size: 10.5, color: { argb: eqStyle.text } };
};

const addIncomeStatementSheet = (workbook, statements) => {
  const { meta, income_statement: is } = statements;
  const cols = [
    { key: "label", header: "البند", width: 44, align: "right" },
    { key: "code", header: "كود الحساب", width: 16, align: "center" },
    { key: "amount", header: "المبلغ (د.ك)", width: 20, align: "right", numFmt: KWD_NUM_FMT },
    { key: "pct", header: "النسبة من صافي الإيراد (%)", width: 24, align: "right", numFmt: PCT_NUM_FMT },
    { key: "xbrl", header: "الوسم المعياري (XBRL / IFRS)", width: 38, align: "left" },
  ];

  const ws = initRtlSheet(
    workbook,
    "قائمة الدخل",
    cols,
    "قائمة الدخل والأرباح والخسائر (Income Statement — IFRS)",
    meta,
  );

  const netRevFils = is.net_revenue_fils || 0;
  const pctOfNetRev = (fils) =>
    netRevFils !== 0 ? Math.round((fils / netRevFils) * 10000) / 100 : 0;

  const rows = [
    {
      label: "إجمالي المبيعات (Gross Sales Revenue)",
      code: "4110",
      amount: is.gross_sales,
      pct: pctOfNetRev(is.gross_sales_fils),
      xbrl: "ifrs-full:Revenue",
    },
    {
      label: "(-) خصم مسموح به (Sales Discounts Allowed)",
      code: "4120",
      amount: -is.sales_discounts,
      pct: pctOfNetRev(-is.sales_discounts_fils),
      xbrl: "ifrs-full:Revenue",
    },
    {
      label: "(-) مردودات ومسموحات المبيعات (Sales Returns & Allowances)",
      code: "4130",
      amount: -is.sales_returns,
      pct: pctOfNetRev(-is.sales_returns_fils),
      xbrl: "ifrs-full:Revenue",
    },
    {
      label: "صافي الإيرادات (Net Revenue)",
      code: "4110-4130",
      amount: is.net_revenue,
      pct: netRevFils !== 0 ? 100 : 0,
      xbrl: "ifrs-full:Revenue",
      bold: true,
      fill: SECTION_FILL,
    },
    {
      label: "تكلفة البضاعة المباعة — إجمالي المبيعات (Cost of Goods Sold)",
      code: "5110",
      amount: is.cogs_sold,
      pct: pctOfNetRev(is.cogs_sold_fils),
      xbrl: "ifrs-full:CostOfSales",
    },
    {
      label: "(-) تكلفة البضاعة المرتجعة للمخزون (Returned Inventory Cost)",
      code: "5110",
      amount: -is.cogs_returned,
      pct: pctOfNetRev(-is.cogs_returned_fils),
      xbrl: "ifrs-full:CostOfSales",
    },
    {
      label: "صافي تكلفة المبيعات (Cost of Sales Net)",
      code: "5110",
      amount: is.cost_of_sales,
      pct: pctOfNetRev(is.cost_of_sales_fils),
      xbrl: "ifrs-full:CostOfSales",
      bold: true,
      fill: SUBHEADER_FILL,
    },
    {
      label: "مجمل الربح (Gross Profit)",
      code: "GP",
      amount: is.gross_profit,
      pct: is.gross_margin_pct,
      xbrl: "ifrs-full:GrossProfit",
      bold: true,
      fill: SECTION_FILL,
    },
    {
      label: "هامش مجمل الربح (Gross Margin %)",
      code: "%",
      amount: is.gross_margin_pct,
      pct: is.gross_margin_pct,
      xbrl: "ifrs-full:GrossProfit",
      isPctAmount: true,
    },
    {
      label: "فروقات التقريب والصندوق (Payment Rounding & Cash Variance)",
      code: "5990",
      amount: is.payment_rounding_variance,
      pct: pctOfNetRev(is.payment_rounding_variance_fils),
      xbrl: "ifrs-full:OtherExpenseByFunction",
    },
    {
      label: "صافي الربح التشغيلي (Net Operating Profit)",
      code: "NOP",
      amount: is.net_operating_profit,
      pct: pctOfNetRev(is.net_operating_profit_fils),
      xbrl: "ifrs-full:ProfitLossFromOperatingActivities",
      bold: true,
      fill: TOTAL_FILL,
      doubleBottom: true,
    },
  ];

  for (const r of rows) {
    const row = ws.addRow({
      label: r.label,
      code: r.code,
      amount: r.amount,
      pct: r.pct,
      xbrl: r.xbrl,
    });
    styleDataRow(row, cols, {
      bold: Boolean(r.bold),
      fill: r.fill || null,
      doubleBottom: Boolean(r.doubleBottom),
    });
    if (r.isPctAmount) {
      row.getCell(3).numFmt = PCT_NUM_FMT;
    }
  }
};

const addBalanceSheet = (workbook, statements) => {
  const { meta, balance_sheet: bs } = statements;
  const cols = [
    { key: "label", header: "البند", width: 44, align: "right" },
    { key: "code", header: "كود الحساب", width: 15, align: "center" },
    { key: "category", header: "التصنيف", width: 24, align: "center" },
    { key: "balance", header: "الرصيد (د.ك)", width: 20, align: "right", numFmt: KWD_NUM_FMT },
    { key: "xbrl", header: "الوسم المعياري (XBRL / IFRS)", width: 38, align: "left" },
  ];

  const ws = initRtlSheet(
    workbook,
    "قائمة المركز المالي",
    cols,
    `قائمة المركز المالي كما في ${bs.as_of_date} (Balance Sheet As Of)`,
    meta,
  );

  const byMethod = bs.cash_and_bank?.by_method || {};
  const methodEntries = [
    ["Cash", "الصندوق (النقدي) — Cash on Hand", "1110"],
    ["K-Net", "البنك — كي نت — Bank K-Net", "1120"],
    ["Visa/Master", "البنك — بطاقات الائتمان — Visa/Master", "1130"],
    ["Link", "البنك — روابط الدفع — Payment Links", "1140"],
    ["Cheque", "شيكات برسم التحصيل — Cheques Under Collection", "1150"],
  ];

  const addSectionBanner = (title) => {
    const r = ws.addRow({ label: title, code: "", category: "", balance: null, xbrl: "" });
    ws.mergeCells(r.number, 1, r.number, cols.length);
    r.height = 22;
    r.getCell(1).fill = SECTION_FILL;
    r.getCell(1).font = { bold: true, size: 11, color: { argb: "FF1E3A8A" } };
    r.getCell(1).alignment = { horizontal: "right", vertical: "middle" };
    applyRowBorders(r, cols.length);
  };

  addSectionBanner("الأصول المتداولة (Current Assets)");

  for (const [key, label, code] of methodEntries) {
    const entry = byMethod[key] || { net: 0 };
    const row = ws.addRow({
      label,
      code,
      category: "النقد وما في حكمه",
      balance: entry.net,
      xbrl: "ifrs-full:CashAndCashEquivalents",
    });
    styleDataRow(row, cols);
  }

  const cashTotalRow = ws.addRow({
    label: "إجمالي النقد والبنوك (Total Cash & Bank)",
    code: "1110-1150",
    category: "النقد وما في حكمه",
    balance: bs.cash_and_bank.total,
    xbrl: "ifrs-full:CashAndCashEquivalents",
  });
  styleDataRow(cashTotalRow, cols, { bold: true, fill: SUBHEADER_FILL });

  const arRow = ws.addRow({
    label: "الذمم المدينة التجارية (Trade Accounts Receivable)",
    code: "1210",
    category: "الذمم المدينة",
    balance: bs.accounts_receivable.total,
    xbrl: "ifrs-full:TradeAndOtherCurrentReceivables",
  });
  styleDataRow(arRow, cols);

  const invOnHandRow = ws.addRow({
    label: "مخزون البضاعة بالمستودعات (Inventory On Hand)",
    code: "1310",
    category: "المخزون",
    balance: bs.inventory.on_hand,
    xbrl: "ifrs-full:Inventories",
  });
  styleDataRow(invOnHandRow, cols);

  const invTransitRow = ws.addRow({
    label: "بضاعة في الطريق بين الفروع (Inventory in Transit)",
    code: "1320",
    category: "المخزون",
    balance: bs.inventory.in_transit,
    xbrl: "ifrs-full:Inventories",
  });
  styleDataRow(invTransitRow, cols);

  const invTotalRow = ws.addRow({
    label: "إجمالي المخزون (Total Inventories)",
    code: "1310-1320",
    category: "المخزون",
    balance: bs.inventory.total,
    xbrl: "ifrs-full:Inventories",
  });
  styleDataRow(invTotalRow, cols, { bold: true, fill: SUBHEADER_FILL });

  const totalAssetsRow = ws.addRow({
    label: "إجمالي الأصول (Total Assets)",
    code: "ASSETS",
    category: "الأصول",
    balance: bs.total_assets,
    xbrl: "ifrs-full:Assets",
  });
  styleDataRow(totalAssetsRow, cols, {
    bold: true,
    fill: TOTAL_FILL,
    doubleBottom: true,
  });

  addSectionBanner("الالتزامات المتداولة وحقوق الملكية والتسويات (Liabilities & Equity/Clearing)");

  const advancesRow = ws.addRow({
    label: "دفعات زائدة وأرصدة دائنة للعملاء (Customer Advances / Overpayments)",
    code: "2110",
    category: "الالتزامات المتداولة",
    balance: bs.customer_overpayments.total,
    xbrl: "ifrs-full:TradeAndOtherCurrentPayables",
  });
  styleDataRow(advancesRow, cols);

  const totalLiabRow = ws.addRow({
    label: "إجمالي الالتزامات (Total Liabilities)",
    code: "LIAB",
    category: "الالتزامات",
    balance: bs.total_liabilities,
    xbrl: "ifrs-full:Liabilities",
  });
  styleDataRow(totalLiabRow, cols, { bold: true, fill: SUBHEADER_FILL });

  const retainedRow = ws.addRow({
    label: "صافي الأرباح التراكمية (Cumulative Net Income)",
    code: "—",
    category: "حقوق الملكية",
    balance: bs.cumulative_net_profit,
    xbrl: "ifrs-full:RetainedEarnings",
  });
  styleDataRow(retainedRow, cols);

  const clearingRow = ws.addRow({
    label: "حساب تسوية تكلفة المخزون والمشتريات (Operational Clearing)",
    code: "3900",
    category: "تسويات المخزون",
    balance: bs.operational_clearing_3900.cumulative,
    xbrl: "ifrs-full:OtherReserves",
  });
  styleDataRow(clearingRow, cols);

  const totalEqLiabRow = ws.addRow({
    label: "إجمالي الالتزامات وحقوق الملكية والتسويات (Total Liabilities & Equity)",
    code: "E+L",
    category: "الالتزامات وحقوق الملكية",
    balance: fromFils(bs.total_liabilities_fils + bs.net_operational_equity_fils),
    xbrl: "ifrs-full:EquityAndLiabilities",
  });
  styleDataRow(totalEqLiabRow, cols, {
    bold: true,
    fill: TOTAL_FILL,
    doubleBottom: true,
  });
};

const addReceivablesSheet = (workbook, statements) => {
  const { meta, balance_sheet: bs } = statements;
  const ar = bs.accounts_receivable;
  const cols = [
    { key: "invoice_number", header: "رقم الفاتورة", width: 20, align: "center" },
    { key: "invoice_date", header: "التاريخ", width: 15, align: "center" },
    { key: "customer_name", header: "العميل", width: 28, align: "right" },
    { key: "customer_phone", header: "الهاتف", width: 16, align: "center" },
    { key: "total_amount", header: "إجمالي الفاتورة (د.ك)", width: 18, align: "right", numFmt: KWD_NUM_FMT },
    { key: "paid_amount", header: "المدفوع (د.ك)", width: 16, align: "right", numFmt: KWD_NUM_FMT },
    { key: "balance_due", header: "الرصيد المتبقي (د.ك)", width: 18, align: "right", numFmt: KWD_NUM_FMT },
    { key: "age_days", header: "أيام الاستحقاق", width: 15, align: "center", numFmt: INT_NUM_FMT },
  ];

  const ws = initRtlSheet(
    workbook,
    "تفاصيل الذمم المدينة",
    cols,
    `تفاصيل الذمم المدينة المفتوحة كما في ${bs.as_of_date} (Open Receivables Aging)`,
    meta,
  );

  const openList = ar.open_invoices || [];
  if (openList.length === 0) {
    const emptyRow = ws.addRow({
      invoice_number: "—",
      invoice_date: bs.as_of_date,
      customer_name: "لا توجد فواتير ذمم مدينة مفتوحة كما في تاريخ التقرير",
      customer_phone: "—",
      total_amount: 0,
      paid_amount: 0,
      balance_due: 0,
      age_days: 0,
    });
    styleDataRow(emptyRow, cols);
  } else {
    for (const inv of openList) {
      const row = ws.addRow({
        invoice_number: inv.invoice_number,
        invoice_date: inv.invoice_date,
        customer_name: inv.customer_name,
        customer_phone: inv.customer_phone,
        total_amount: inv.total_amount,
        paid_amount: inv.paid_amount,
        balance_due: inv.balance_due,
        age_days: inv.age_days,
      });
      styleDataRow(row, cols);
    }
  }

  const listedTotalFils = openList.reduce(
    (s, r) => s + (r.total_fils ?? toFils(r.total_amount)),
    0,
  );
  const listedPaidFils = openList.reduce(
    (s, r) => s + (r.paid_fils ?? toFils(r.paid_amount)),
    0,
  );
  const openSummaryNote =
    ar.open_count > openList.length
      ? `إجمالي الذمم المدينة (${ar.open_count} فاتورة — أعلى ${openList.length} معروضة)`
      : "إجمالي الذمم المدينة كما في تاريخ الإقفال";

  const totalOpenRow = ws.addRow({
    invoice_number: `الإجمالي (${ar.open_count} فاتورة)`,
    invoice_date: bs.as_of_date,
    customer_name: openSummaryNote,
    customer_phone: "—",
    total_amount: fromFils(listedTotalFils),
    paid_amount: fromFils(listedPaidFils),
    balance_due: ar.total,
    age_days: 0,
  });
  styleDataRow(totalOpenRow, cols, {
    bold: true,
    fill: TOTAL_FILL,
    doubleBottom: true,
  });

  ws.addRow([]);

  const agingHeader = ws.addRow([
    "ملخص أعمار الذمم المدينة (Aging Summary)",
    "عدد الفواتير",
    "المبلغ (د.ك)",
  ]);
  agingHeader.height = 22;
  for (let c = 1; c <= 3; c += 1) {
    const cell = agingHeader.getCell(c);
    cell.fill = HEADER_FILL;
    cell.font = { bold: true, size: 10.5, color: { argb: "FFFFFFFF" } };
    cell.alignment = { horizontal: "center", vertical: "middle" };
    cell.border = THIN_BORDER;
  }

  const bucketLabels = [
    ["0-30", "0 - 30 يوم"],
    ["31-60", "31 - 60 يوم"],
    ["61-90", "61 - 90 يوم"],
    ["90+", "أكثر من 90 يوم"],
  ];

  for (const [key, label] of bucketLabels) {
    const b = ar.aging_buckets?.[key] || { count: 0, amount: 0 };
    const r = ws.addRow([label, b.count, b.amount]);
    r.height = 20;
    r.getCell(1).alignment = { horizontal: "right", vertical: "middle" };
    r.getCell(2).alignment = { horizontal: "center", vertical: "middle" };
    r.getCell(2).numFmt = INT_NUM_FMT;
    r.getCell(3).alignment = { horizontal: "right", vertical: "middle" };
    r.getCell(3).numFmt = KWD_NUM_FMT;
    applyRowBorders(r, 3);
  }
};

const addInventorySheet = (workbook, statements) => {
  const { meta, balance_sheet: bs } = statements;
  const inv = bs.inventory;
  const cols = [
    { key: "metric", header: "بيان التقييم", width: 44, align: "right" },
    { key: "qty", header: "العدد / الأمتار", width: 24, align: "center" },
    { key: "value", header: "القيمة (د.ك)", width: 20, align: "right", numFmt: KWD_NUM_FMT },
    { key: "notes", header: "ملاحظات المعيار المحاسبي (IAS 2)", width: 46, align: "right", wrapText: true },
  ];

  const ws = initRtlSheet(
    workbook,
    "تقييم المخزون",
    cols,
    `تقييم المخزون كما في ${bs.as_of_date} (IAS 2 Inventory Valuation)`,
    meta,
  );

  const rows = [
    {
      metric: "طريقة التقييم المعتمدة (Valuation Method)",
      qty: inv.is_historical_as_of ? "تاريخي (As-Of)" : "مباشر (Live)",
      value: inv.total,
      notes: inv.is_historical_as_of
        ? "reconstructed_as_of — تقييم مسترجع بعكس حركات ما بعد تاريخ الإقفال"
        : "current_live — التقييم الفعلي الحي للمخزون المتوفر وفي الطريق",
      fill: SECTION_FILL,
      bold: true,
    },
    {
      metric: "مخزون المستودعات الحالي (Live On-Hand)",
      qty: `${inv.on_hand_count} صنف (${Number(inv.on_hand_meters || 0).toFixed(3)} م)`,
      value: inv.on_hand_current,
      notes: "الأصناف بحالة In Stock و Reserved (1310)",
    },
  ];

  if (inv.is_historical_as_of) {
    rows.push(
      {
        metric: "(+) عكس تكلفة المبيعات بعد تاريخ الإقفال (Post-Period Sales COGS)",
        qty: "—",
        value: inv.cogs_after,
        notes: "تُضاف لتعويض المخزون المباع بعد تاريخ نهاية الفترة",
      },
      {
        metric: "(-) عكس تكلفة المرتجعات بعد تاريخ الإقفال (Post-Period Refund COGS)",
        qty: "—",
        value: -inv.cogs_ref_after,
        notes: "تُخصم لاستبعاد المخزون المسترد بعد تاريخ نهاية الفترة",
      },
    );
  }

  rows.push(
    {
      metric: "صافي مخزون البضاعة بالمستودعات (1310)",
      qty: `${inv.on_hand_count} صنف (${Number(inv.on_hand_meters || 0).toFixed(3)} م)`,
      value: inv.on_hand,
      notes: "ifrs-full:Inventories — حساب 1310",
      bold: true,
      fill: SUBHEADER_FILL,
    },
    {
      metric: "بضاعة في الطريق بين الفروع — تحويلات معلقة (1320)",
      qty: `${inv.in_transit_count} تحويل (${Number(inv.in_transit_meters || 0).toFixed(3)} م)`,
      value: inv.in_transit,
      notes: "ifrs-full:Inventories — تحويلات بحالة pending (حساب 1320)",
    },
    {
      metric: "إجمالي قيمة المخزون (Total Inventory Value)",
      qty: `${inv.on_hand_count + inv.in_transit_count} بند`,
      value: inv.total,
      notes: "إجمالي بند المخزون في قائمة المركز المالي (1310 + 1320)",
      bold: true,
      fill: TOTAL_FILL,
      doubleBottom: true,
    },
    {
      metric: "أصناف مخزون بتكلفة صفرية (Zero-Cost Items Count)",
      qty: inv.zero_cost_count,
      value: 0,
      notes:
        inv.zero_cost_count > 0
          ? "تنبيه: توجد أصناف فعالة بتكلفة متر <= 0.000 د.ك تؤثر على دقة التقييم"
          : "جميع الأصناف النشطة مسجلة بتكلفة موجبة",
    },
  );

  if (inv.is_historical_as_of) {
    rows.push({
      metric: "أصناف تم تعديلها أو إضافتها بعد تاريخ الإقفال",
      qty: inv.updated_after_end_count,
      value: 0,
      notes:
        inv.updated_after_end_count > 0
          ? "تنبيه تدقيقي: توجد تعديلات مخزنية لاحقة لتاريخ التقرير"
          : "لا توجد تعديلات مخزنية بعد تاريخ التقرير",
    });
  }

  for (const r of rows) {
    const row = ws.addRow({
      metric: r.metric,
      qty: r.qty,
      value: r.value,
      notes: r.notes,
    });
    styleDataRow(row, cols, {
      bold: Boolean(r.bold),
      fill: r.fill || null,
      doubleBottom: Boolean(r.doubleBottom),
    });
  }
};

const addAuditChecksSheet = (workbook, statements) => {
  const { meta, audit_checks: checks } = statements;
  const cols = [
    { key: "id", header: "رمز الفحص", width: 26, align: "left" },
    { key: "status_ar", header: "الحالة", width: 14, align: "center" },
    { key: "title_ar", header: "عنوان الفحص (عربي)", width: 38, align: "right" },
    { key: "title_en", header: "عنوان الفحص (إنجليزي)", width: 34, align: "left" },
    { key: "count", header: "العدد", width: 12, align: "center", numFmt: INT_NUM_FMT },
    { key: "amount", header: "الأثر المالي (د.ك)", width: 18, align: "right", numFmt: KWD_NUM_FMT },
    { key: "details", header: "التفاصيل والملاحظات", width: 52, align: "right", wrapText: true },
  ];

  const ws = initRtlSheet(
    workbook,
    "فحص التدقيق والملاحظات",
    cols,
    "فحص التدقيق الآلي والملاحظات المحاسبية (Automated Audit Checks)",
    meta,
  );

  for (const chk of checks || []) {
    const st = SEVERITY_STYLE[chk.severity] || SEVERITY_STYLE.ok;
    const row = ws.addRow({
      id: chk.id,
      status_ar: st.label_ar,
      title_ar: chk.title_ar,
      title_en: chk.title_en,
      count: chk.count ?? 0,
      amount: chk.amount ?? 0,
      details: chk.details || "",
    });
    styleDataRow(row, cols);
    const statusCell = row.getCell(2);
    statusCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: st.fg } };
    statusCell.font = { bold: true, size: 10.5, color: { argb: st.text } };
  }
};

/**
 * Generates an Arabic RTL 6-sheet ExcelJS Qayd / IFRS XBRL Audit Workbook Buffer.
 *
 * @param {Object} statements Output from buildFinancialStatementsFromRawData / getFinancialStatements
 * @returns {Promise<Buffer>}
 */
export const generateQaydAuditWorkbookBuffer = async (statements) => {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = statements?.meta?.tenant_name || "Qummash Accounting Engine";
  workbook.created = new Date();

  addTrialBalanceSheet(workbook, statements);
  addIncomeStatementSheet(workbook, statements);
  addBalanceSheet(workbook, statements);
  addReceivablesSheet(workbook, statements);
  addInventorySheet(workbook, statements);
  addAuditChecksSheet(workbook, statements);

  const raw = await workbook.xlsx.writeBuffer();
  return Buffer.from(raw);
};
