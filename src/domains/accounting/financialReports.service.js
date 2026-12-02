import { QueryTypes } from "sequelize";
import sequelize from "../../config/database.js";
import { toFils, fromFils, formatFils } from "../../utils/filsMath.js";
import { startOfKuwaitDay, endOfKuwaitDay } from "../../utils/kuwaitTime.js";

const SCHEMA_RE = /^[a-zA-Z0-9_]+$/;
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const KUWAIT_OFFSET_MS = 3 * 60 * 60 * 1000;

export const PAYMENT_METHODS = ["Cash", "K-Net", "Visa/Master", "Link", "Cheque"];

export const PAYMENT_METHOD_ACCOUNT_MAP = {
  Cash: "1110",
  "K-Net": "1120",
  "Visa/Master": "1130",
  Link: "1140",
  Cheque: "1150",
};

export const CHART_OF_ACCOUNTS = [
  {
    code: "1110",
    name_ar: "الصندوق (النقدي)",
    name_en: "Cash on Hand",
    category: "Asset",
    category_ar: "الأصول المتداولة",
    normal_balance: "DR",
    xbrl_tag: "ifrs-full:CashAndCashEquivalents",
  },
  {
    code: "1120",
    name_ar: "البنك — كي نت",
    name_en: "Bank — K-Net",
    category: "Asset",
    category_ar: "الأصول المتداولة",
    normal_balance: "DR",
    xbrl_tag: "ifrs-full:CashAndCashEquivalents",
  },
  {
    code: "1130",
    name_ar: "البنك — بطاقات الائتمان",
    name_en: "Bank — Visa/Mastercard",
    category: "Asset",
    category_ar: "الأصول المتداولة",
    normal_balance: "DR",
    xbrl_tag: "ifrs-full:CashAndCashEquivalents",
  },
  {
    code: "1140",
    name_ar: "البنك — روابط الدفع",
    name_en: "Bank — Payment Links",
    category: "Asset",
    category_ar: "الأصول المتداولة",
    normal_balance: "DR",
    xbrl_tag: "ifrs-full:CashAndCashEquivalents",
  },
  {
    code: "1150",
    name_ar: "شيكات برسم التحصيل",
    name_en: "Cheques Under Collection",
    category: "Asset",
    category_ar: "الأصول المتداولة",
    normal_balance: "DR",
    xbrl_tag: "ifrs-full:CashAndCashEquivalents",
  },
  {
    code: "1210",
    name_ar: "الذمم المدينة التجارية (العملاء)",
    name_en: "Trade Accounts Receivable",
    category: "Asset",
    category_ar: "الأصول المتداولة",
    normal_balance: "DR",
    xbrl_tag: "ifrs-full:TradeAndOtherCurrentReceivables",
  },
  {
    code: "1310",
    name_ar: "مخزون البضاعة بالمستودعات",
    name_en: "Merchandise Inventory (On Hand)",
    category: "Asset",
    category_ar: "الأصول المتداولة",
    normal_balance: "DR",
    xbrl_tag: "ifrs-full:Inventories",
  },
  {
    code: "1320",
    name_ar: "بضاعة في الطريق بين الفروع",
    name_en: "Inventory in Transit",
    category: "Asset",
    category_ar: "الأصول المتداولة",
    normal_balance: "DR",
    xbrl_tag: "ifrs-full:Inventories",
  },
  {
    code: "2110",
    name_ar: "دفعات زائدة وأرصدة دائنة للعملاء",
    name_en: "Customer Overpayments / Advances",
    category: "Liability",
    category_ar: "الالتزامات المتداولة",
    normal_balance: "CR",
    xbrl_tag: "ifrs-full:TradeAndOtherCurrentPayables",
  },
  {
    code: "3900",
    name_ar: "حساب تسوية تكلفة المخزون والمشتريات",
    name_en: "Inventory Cost & Stock-In Clearing",
    category: "Equity",
    category_ar: "حقوق الملكية والتسويات",
    normal_balance: "CR",
    xbrl_tag: "ifrs-full:OtherReserves",
  },
  {
    code: "4110",
    name_ar: "إجمالي المبيعات",
    name_en: "Gross Sales Revenue",
    category: "Revenue",
    category_ar: "الإيرادات",
    normal_balance: "CR",
    xbrl_tag: "ifrs-full:Revenue",
  },
  {
    code: "4120",
    name_ar: "خصم مسموح به",
    name_en: "Sales Discounts Allowed",
    category: "Contra-Revenue",
    category_ar: "تخفيض الإيرادات",
    normal_balance: "DR",
    xbrl_tag: "ifrs-full:Revenue",
  },
  {
    code: "4130",
    name_ar: "مردودات ومسموحات المبيعات",
    name_en: "Sales Returns & Allowances",
    category: "Contra-Revenue",
    category_ar: "تخفيض الإيرادات",
    normal_balance: "DR",
    xbrl_tag: "ifrs-full:Revenue",
  },
  {
    code: "5110",
    name_ar: "تكلفة البضاعة المباعة (صافي)",
    name_en: "Cost of Sales (Net)",
    category: "Cost of Sales",
    category_ar: "تكلفة المبيعات",
    normal_balance: "DR",
    xbrl_tag: "ifrs-full:CostOfSales",
  },
  {
    code: "5990",
    name_ar: "فروقات التقريب والصندوق",
    name_en: "Payment Rounding & Cash Variance",
    category: "Expense",
    category_ar: "مصروفات وفروقات تشغيلية",
    normal_balance: "DR",
    xbrl_tag: "ifrs-full:OtherExpenseByFunction",
  },
];

const NON_FINAL_INVOICE_STATUSES = new Set(["Proforma", "Void"]);
const ACTIVE_INVENTORY_STATUSES = new Set(["In Stock", "Reserved"]);

const createHttpError = (statusCode, message) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
};

/**
 * Validates that a YYYY-MM-DD calendar date is real (e.g., rejects 2026-02-31).
 */
const isValidDateInput = (input) => {
  if (input === null || input === undefined || input === "") return false;
  if (input instanceof Date) return !Number.isNaN(input.getTime());
  const trimmed = String(input).trim();
  if (!trimmed) return false;
  const match = DATE_ONLY_RE.exec(trimmed);
  if (match) {
    const y = Number(match[1]);
    const m = Number(match[2]);
    const d = Number(match[3]);
    const probe = new Date(Date.UTC(y, m - 1, d));
    return (
      probe.getUTCFullYear() === y &&
      probe.getUTCMonth() + 1 === m &&
      probe.getUTCDate() === d
    );
  }
  const parsed = new Date(trimmed);
  return !Number.isNaN(parsed.getTime());
};

/**
 * Converts a Date or timestamp to Kuwait local YYYY-MM-DD string (UTC+3).
 */
export const toKuwaitYmdString = (input = new Date()) => {
  if (typeof input === "string" && DATE_ONLY_RE.test(input.trim())) {
    return input.trim();
  }
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return "";
  const shifted = new Date(d.getTime() + KUWAIT_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const day = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

/**
 * Parses and validates Kuwait UTC+3 period bounds [startUtc, endUtc].
 */
export const resolveAccountingPeriod = (startDate, endDate, now = new Date()) => {
  if (!isValidDateInput(startDate) || !isValidDateInput(endDate)) {
    throw createHttpError(
      400,
      "Valid startDate and endDate are required (YYYY-MM-DD or ISO 8601).",
    );
  }
  const startUtc = startOfKuwaitDay(startDate);
  const endUtc = endOfKuwaitDay(endDate);
  if (Number.isNaN(startUtc.getTime()) || Number.isNaN(endUtc.getTime())) {
    throw createHttpError(400, "Invalid startDate or endDate.");
  }
  if (startUtc.getTime() > endUtc.getTime()) {
    throw createHttpError(400, "startDate must be on or before endDate.");
  }
  const startYmd = toKuwaitYmdString(startUtc);
  const endYmd = toKuwaitYmdString(endUtc);
  const todayKuwait = toKuwaitYmdString(now);

  return {
    startUtc,
    endUtc,
    beforeStartMs: startUtc.getTime() - 1,
    startYmd,
    endYmd,
    todayKuwait,
    isHistoricalAsOf: endYmd < todayKuwait,
  };
};

const toMs = (raw) => {
  if (!raw) return NaN;
  const ms = raw instanceof Date ? raw.getTime() : new Date(raw).getTime();
  return Number.isFinite(ms) ? ms : NaN;
};

const kuwaitDayDiff = (fromMs, toYmd) => {
  const fromYmd = toKuwaitYmdString(new Date(fromMs));
  if (!fromYmd || !toYmd) return 0;
  const [fy, fm, fd] = fromYmd.split("-").map(Number);
  const [ty, tm, td] = toYmd.split("-").map(Number);
  const diff = Math.floor(
    (Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86400000,
  );
  return Math.max(0, diff);
};

const normalizeMethod = (method) =>
  PAYMENT_METHOD_ACCOUNT_MAP[method] ? method : "Cash";

const createMethodBucketsFils = () => ({
  Cash: 0,
  "K-Net": 0,
  "Visa/Master": 0,
  Link: 0,
  Cheque: 0,
});

const parsePositiveNum = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

const resolveQuantity = (rawQty, fallback = 1) => {
  if (rawQty === null || rawQty === undefined || rawQty === "") return fallback;
  const n = Number(rawQty);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

const matchesBranch = (rowBranchId, targetBranchId) => {
  if (!targetBranchId) return true;
  if (rowBranchId === null || rowBranchId === undefined) return false;
  return Number(rowBranchId) === Number(targetBranchId);
};

const collectTransferItemRows = (rawData) => {
  const transfers = Array.isArray(rawData?.stock_transfers)
    ? rawData.stock_transfers
    : [];
  const transferItems = Array.isArray(rawData?.stock_transfer_items)
    ? rawData.stock_transfer_items
    : [];

  if (transferItems.length > 0) {
    const transferMap = new Map(transfers.map((st) => [Number(st.id), st]));
    return transferItems.map((sti) => {
      const parent = transferMap.get(Number(sti.transfer_id)) || {};
      return {
        transfer_id: sti.transfer_id ?? parent.id,
        status: sti.status ?? parent.status ?? "pending",
        from_branch_id: sti.from_branch_id ?? parent.from_branch_id,
        to_branch_id: sti.to_branch_id ?? parent.to_branch_id,
        meters: sti.meters,
        cost_per_meter: sti.cost_per_meter,
        snapshot_cost_per_meter:
          sti.snapshot_cost_per_meter ??
          sti.item_snapshot?.cost_per_meter ??
          0,
      };
    });
  }

  const rows = [];
  for (const st of transfers) {
    if (Array.isArray(st.items) && st.items.length > 0) {
      for (const sti of st.items) {
        rows.push({
          transfer_id: st.id,
          status: st.status ?? "pending",
          from_branch_id: st.from_branch_id,
          to_branch_id: st.to_branch_id,
          meters: sti.meters,
          cost_per_meter: sti.cost_per_meter,
          snapshot_cost_per_meter:
            sti.snapshot_cost_per_meter ??
            sti.item_snapshot?.cost_per_meter ??
            0,
        });
      }
    } else if (st.meters !== undefined) {
      rows.push({
        transfer_id: st.transfer_id ?? st.id,
        status: st.status ?? "pending",
        from_branch_id: st.from_branch_id,
        to_branch_id: st.to_branch_id,
        meters: st.meters,
        cost_per_meter: st.cost_per_meter,
        snapshot_cost_per_meter:
          st.snapshot_cost_per_meter ?? st.item_snapshot?.cost_per_meter ?? 0,
      });
    }
  }
  return rows;
};

/**
 * Pure, deterministic integer-fils IFRS / Kuwait MOCI Qayd financial statement engine.
 *
 * All monetary amounts are accumulated as integer fils (1 KWD = 1,000 fils) via filsMath,
 * proving double-entry Trial Balance reconciliation (Debits === Credits) with 0 fils imbalance.
 *
 * @param {Object} rawData
 * @param {Object} options
 */
export const buildFinancialStatementsFromRawData = (rawData = {}, options = {}) => {
  const {
    startDate,
    endDate,
    branchId = null,
    branchName,
    tenant = {},
    todayKuwait: todayKuwaitOverride,
    now = new Date(),
  } = options;

  const period = resolveAccountingPeriod(
    startDate,
    endDate,
    todayKuwaitOverride ? startOfKuwaitDay(todayKuwaitOverride) : now,
  );
  const startMs = period.startUtc.getTime();
  const endMs = period.endUtc.getTime();
  const beforeStartMs = period.beforeStartMs;

  const normalizedBranchId =
    branchId !== null && branchId !== undefined && branchId !== ""
      ? Number(branchId)
      : null;

  // 1. Index finalized invoices (exclude Proforma & Void)
  const rawInvoices = Array.isArray(rawData.invoices) ? rawData.invoices : [];
  const customerMap = new Map(
    (Array.isArray(rawData.customers) ? rawData.customers : []).map((c) => [
      Number(c.id),
      c,
    ]),
  );

  const finalizedInvoices = [];
  const finalizedInvoiceMap = new Map();

  for (const inv of rawInvoices) {
    if (!inv || NON_FINAL_INVOICE_STATUSES.has(inv.status)) continue;
    if (!matchesBranch(inv.branch_id, normalizedBranchId)) continue;

    const effRaw =
      inv.effective_at ??
      inv.converted_at ??
      inv.convertedAt ??
      inv.created_at ??
      inv.createdAt;
    const effMs = toMs(effRaw);
    if (!Number.isFinite(effMs)) continue;

    const netFils = toFils(inv.total_amount);
    const discountFils = toFils(inv.total_discount);
    const grossFils = netFils + discountFils;

    const cust = customerMap.get(Number(inv.customer_id));
    const entry = {
      id: Number(inv.id),
      invoice_number: inv.invoice_number || `INV-${inv.id}`,
      customer_id: inv.customer_id ?? null,
      customer_name:
        inv.customer_name || inv.customer?.full_name || cust?.full_name || "—",
      customer_phone:
        inv.customer_phone || inv.customer?.phone || cust?.phone || "—",
      branch_id: inv.branch_id ?? null,
      branch_name: inv.branch_name || inv.branch?.name || branchName || "—",
      status: inv.status,
      effMs,
      createdIso: new Date(effMs).toISOString(),
      invoiceDateYmd: toKuwaitYmdString(new Date(effMs)),
      netFils,
      discountFils,
      grossFils,
    };
    finalizedInvoices.push(entry);
    finalizedInvoiceMap.set(entry.id, entry);
  }

  // 2. Process invoice payments for period, cumulative <= endUtc, and <= beforeStart
  const pPeriod = createMethodBucketsFils();
  const pAsOf = createMethodBucketsFils();
  const paidBeforeByInv = new Map();
  const paidEndByInv = new Map();
  let chequeAsOfCount = 0;
  let chequePeriodCount = 0;

  const rawPayments = Array.isArray(rawData.invoice_payments)
    ? rawData.invoice_payments
    : [];

  for (const ip of rawPayments) {
    if (!ip) continue;
    const inv = finalizedInvoiceMap.get(Number(ip.invoice_id));
    if (!inv) continue;

    const ipMs = toMs(ip.created_at ?? ip.createdAt);
    if (!Number.isFinite(ipMs) || ipMs > endMs) continue;

    const amtFils = toFils(ip.amount);
    const method = normalizeMethod(ip.method);

    pAsOf[method] += amtFils;
    paidEndByInv.set(inv.id, (paidEndByInv.get(inv.id) || 0) + amtFils);

    if (method === "Cheque") chequeAsOfCount += 1;

    if (ipMs <= beforeStartMs) {
      paidBeforeByInv.set(inv.id, (paidBeforeByInv.get(inv.id) || 0) + amtFils);
    } else if (ipMs >= startMs) {
      pPeriod[method] += amtFils;
      if (method === "Cheque") chequePeriodCount += 1;
    }
  }

  // 3. Point-in-time AR(t) & Overpay(t) at beforeStart and endUtc
  let arBeforeFils = 0;
  let overpayBeforeFils = 0;
  let arEndFils = 0;
  let overpayEndFils = 0;

  const agingBuckets = {
    "0-30": { count: 0, amount_fils: 0, amount: 0 },
    "31-60": { count: 0, amount_fils: 0, amount: 0 },
    "61-90": { count: 0, amount_fils: 0, amount: 0 },
    "90+": { count: 0, amount_fils: 0, amount: 0 },
  };
  const openDebtors = [];

  // Period and cumulative Gross Sales & Discounts
  let grossSalesPeriodFils = 0;
  let discountsPeriodFils = 0;
  let periodInvoiceCount = 0;
  let grossSalesCumFils = 0;
  let discountsCumFils = 0;

  for (const inv of finalizedInvoices) {
    const invoicedBefore = inv.effMs <= beforeStartMs ? inv.netFils : 0;
    const paidBefore = paidBeforeByInv.get(inv.id) || 0;
    arBeforeFils += Math.max(0, invoicedBefore - paidBefore);
    overpayBeforeFils += Math.max(0, paidBefore - invoicedBefore);

    const invoicedEnd = inv.effMs <= endMs ? inv.netFils : 0;
    const paidEnd = paidEndByInv.get(inv.id) || 0;
    const arInvEnd = Math.max(0, invoicedEnd - paidEnd);
    const overpayInvEnd = Math.max(0, paidEnd - invoicedEnd);
    arEndFils += arInvEnd;
    overpayEndFils += overpayInvEnd;

    if (inv.effMs <= endMs) {
      grossSalesCumFils += inv.grossFils;
      discountsCumFils += inv.discountFils;
    }

    if (inv.effMs >= startMs && inv.effMs <= endMs) {
      grossSalesPeriodFils += inv.grossFils;
      discountsPeriodFils += inv.discountFils;
      periodInvoiceCount += 1;
    }

    if (arInvEnd > 0 && inv.effMs <= endMs) {
      const ageDays = kuwaitDayDiff(inv.effMs, period.endYmd);
      const bucket =
        ageDays <= 30
          ? "0-30"
          : ageDays <= 60
            ? "31-60"
            : ageDays <= 90
              ? "61-90"
              : "90+";

      agingBuckets[bucket].count += 1;
      agingBuckets[bucket].amount_fils += arInvEnd;

      openDebtors.push({
        invoice_id: inv.id,
        invoice_number: inv.invoice_number,
        invoice_date: inv.invoiceDateYmd,
        created_at: inv.createdIso,
        status: inv.status,
        branch_id: inv.branch_id,
        branch_name: inv.branch_name,
        customer_id: inv.customer_id,
        customer_name: inv.customer_name,
        customer_phone: inv.customer_phone,
        total_fils: inv.netFils,
        total_amount: fromFils(inv.netFils),
        paid_fils: paidEnd,
        paid_amount: fromFils(paidEnd),
        balance_due_fils: arInvEnd,
        balance_due: fromFils(arInvEnd),
        age_days: ageDays,
        aging_bucket: bucket,
      });
    }
  }

  for (const key of Object.keys(agingBuckets)) {
    agingBuckets[key].amount = fromFils(agingBuckets[key].amount_fils);
  }

  openDebtors.sort(
    (a, b) =>
      b.balance_due_fils - a.balance_due_fils ||
      b.age_days - a.age_days ||
      a.invoice_id - b.invoice_id,
  );

  const deltaArFils = arEndFils - arBeforeFils;
  const deltaOverpayFils = overpayEndFils - overpayBeforeFils;

  // 4. Completed Refunds & Refund Payments
  const rawRefunds = Array.isArray(rawData.refunds) ? rawData.refunds : [];
  const completedRefundMap = new Map();
  let returnsPeriodFils = 0;
  let returnsCumFils = 0;
  let periodRefundCount = 0;

  for (const r of rawRefunds) {
    if (!r || r.status !== "Completed") continue;
    if (!matchesBranch(r.branch_id, normalizedBranchId)) continue;

    const rMs = toMs(r.created_at ?? r.createdAt);
    if (!Number.isFinite(rMs)) continue;

    const totalFils = toFils(r.total_amount);
    completedRefundMap.set(Number(r.id), {
      id: Number(r.id),
      invoice_id: Number(r.invoice_id),
      rMs,
      totalFils,
    });

    if (rMs <= endMs) {
      returnsCumFils += totalFils;
    }
    if (rMs >= startMs && rMs <= endMs) {
      returnsPeriodFils += totalFils;
      periodRefundCount += 1;
    }
  }

  const rpPeriod = createMethodBucketsFils();
  const rpAsOf = createMethodBucketsFils();
  let chequeRefundAsOfFils = 0;

  const rawRefundPayments = Array.isArray(rawData.refund_payments)
    ? rawData.refund_payments
    : [];

  for (const rp of rawRefundPayments) {
    if (!rp) continue;
    const refund = completedRefundMap.get(Number(rp.refund_id));
    if (!refund) continue;

    const rMs = refund.rMs;
    if (rMs > endMs) continue;

    const amtFils = toFils(rp.amount);
    const method = normalizeMethod(rp.method);

    rpAsOf[method] += amtFils;
    if (method === "Cheque") chequeRefundAsOfFils += amtFils;

    if (rMs >= startMs && rMs <= endMs) {
      rpPeriod[method] += amtFils;
    }
  }

  // Delta Cash & As-Of Cash by payment method
  const deltaCash = createMethodBucketsFils();
  const cashAsOf = createMethodBucketsFils();
  let totalDeltaCashFils = 0;
  let totalCashAsOfFils = 0;
  let totalRpPeriodFils = 0;
  let totalRpAsOfFils = 0;
  let totalPPeriodFils = 0;

  for (const method of PAYMENT_METHODS) {
    deltaCash[method] = pPeriod[method] - rpPeriod[method];
    cashAsOf[method] = pAsOf[method] - rpAsOf[method];
    totalDeltaCashFils += deltaCash[method];
    totalCashAsOfFils += cashAsOf[method];
    totalPPeriodFils += pPeriod[method];
    totalRpPeriodFils += rpPeriod[method];
    totalRpAsOfFils += rpAsOf[method];
  }

  const roundingVariancePeriodFils = totalRpPeriodFils - returnsPeriodFils;
  const roundingVarianceCumFils = totalRpAsOfFils - returnsCumFils;

  // 5. COGS Sold, COGS Returned, Line Sums, and Post-endUtc Reversal (for Historical As-Of)
  const rawInvoiceItems = Array.isArray(rawData.invoice_items)
    ? rawData.invoice_items
    : [];
  const invoiceItemMap = new Map();
  const lineSumByInvoiceId = new Map();

  let cogsSoldPeriodFils = 0;
  let cogsSoldCumFils = 0;
  let cogsAfterFils = 0;
  let periodMetersSold = 0;
  let zeroCostSalesLineCount = 0;
  let zeroCostSalesRevenueFils = 0;

  for (const it of rawInvoiceItems) {
    if (!it) continue;
    const inv = finalizedInvoiceMap.get(Number(it.invoice_id));
    if (!inv) continue;

    if (it.id !== undefined && it.id !== null) {
      invoiceItemMap.set(Number(it.id), it);
    }

    const linePriceFils = toFils(it.total_price);
    lineSumByInvoiceId.set(
      inv.id,
      (lineSumByInvoiceId.get(inv.id) || 0) + linePriceFils,
    );

    const meters = parsePositiveNum(it.meters);
    const qty = resolveQuantity(it.quantity, 1);
    const costPerMeter = parsePositiveNum(it.cost_per_meter_snapshot);
    const lineCogsFils = toFils(costPerMeter * meters * qty);

    if (inv.effMs <= endMs) {
      cogsSoldCumFils += lineCogsFils;
    }
    if (inv.effMs >= startMs && inv.effMs <= endMs) {
      cogsSoldPeriodFils += lineCogsFils;
      periodMetersSold += meters * qty;
      if (toFils(it.cost_per_meter_snapshot) <= 0) {
        zeroCostSalesLineCount += 1;
        zeroCostSalesRevenueFils += linePriceFils;
      }
    } else if (period.isHistoricalAsOf && inv.effMs > endMs) {
      cogsAfterFils += lineCogsFils;
    }
  }

  const rawRefundItems = Array.isArray(rawData.refund_items)
    ? rawData.refund_items
    : [];

  let cogsReturnedPeriodFils = 0;
  let cogsReturnedCumFils = 0;
  let cogsRefAfterFils = 0;
  let periodMetersReturned = 0;

  for (const ri of rawRefundItems) {
    if (!ri) continue;
    const refund = completedRefundMap.get(Number(ri.refund_id));
    if (!refund) continue;

    const invItem = invoiceItemMap.get(Number(ri.invoice_item_id));
    const directCost =
      parsePositiveNum(ri.effective_cost_per_meter) ||
      parsePositiveNum(ri.cost_per_meter_snapshot) ||
      parsePositiveNum(invItem?.cost_per_meter_snapshot);

    const meters = parsePositiveNum(ri.meters);
    const qtyRefunded = resolveQuantity(ri.quantity_refunded, 1);
    const itemCogsFils = toFils(directCost * meters * qtyRefunded);

    if (refund.rMs <= endMs) {
      cogsReturnedCumFils += itemCogsFils;
    }
    if (refund.rMs >= startMs && refund.rMs <= endMs) {
      cogsReturnedPeriodFils += itemCogsFils;
      periodMetersReturned += meters * qtyRefunded;
    } else if (period.isHistoricalAsOf && refund.rMs > endMs) {
      cogsRefAfterFils += itemCogsFils;
    }
  }

  const prePeriodCogsSoldFils = Number(rawData?.pre_period_cogs?.sold_fils) || 0;
  const prePeriodCogsReturnedFils =
    Number(rawData?.pre_period_cogs?.returned_fils) || 0;

  const cogsNetPeriodFils = cogsSoldPeriodFils - cogsReturnedPeriodFils;
  const cogsNetCumFils =
    prePeriodCogsSoldFils +
    cogsSoldCumFils -
    (prePeriodCogsReturnedFils + cogsReturnedCumFils);

  // 6. Closing Inventory (On-Hand + In-Transit, with Historical As-Of Reconstruction)
  const rawInventory = Array.isArray(rawData.inventory_items)
    ? rawData.inventory_items
    : [];

  let onHandCurrentFils = 0;
  let reservedCurrentFils = 0;
  let onHandCount = 0;
  let onHandMeters = 0;
  let zeroCostInventoryCount = 0;
  let zeroCostInventoryRetailFils = 0;
  let updatedAfterEndCount = 0;
  let updatedAfterEndValueFils = 0;

  for (const item of rawInventory) {
    if (!item || !matchesBranch(item.branch_id, normalizedBranchId)) continue;

    const updatedMs = toMs(item.updated_at ?? item.updatedAt);
    const createdMs = toMs(item.created_at ?? item.createdAt);
    const isModifiedAfterEnd =
      period.isHistoricalAsOf &&
      ((Number.isFinite(updatedMs) && updatedMs > endMs) ||
        (Number.isFinite(createdMs) && createdMs > endMs));

    const lengthM = parsePositiveNum(item.length_m);
    const qty = resolveQuantity(item.quantity, 1);
    const totalMeters = lengthM * qty;
    const costPerMeter = parsePositiveNum(item.cost_per_meter);
    const pricePerMeter = parsePositiveNum(item.price_per_meter);
    const itemCostFils = toFils(totalMeters * costPerMeter);

    if (isModifiedAfterEnd) {
      updatedAfterEndCount += 1;
      updatedAfterEndValueFils += itemCostFils;
    }

    if (!ACTIVE_INVENTORY_STATUSES.has(item.status)) continue;

    onHandCount += 1;
    onHandMeters += totalMeters;
    onHandCurrentFils += itemCostFils;
    if (item.status === "Reserved") {
      reservedCurrentFils += itemCostFils;
    }

    if (toFils(item.cost_per_meter) <= 0) {
      zeroCostInventoryCount += 1;
      zeroCostInventoryRetailFils += toFils(totalMeters * pricePerMeter);
    }
  }

  onHandMeters = Math.round(onHandMeters * 1000) / 1000;

  const onHandFils = period.isHistoricalAsOf
    ? onHandCurrentFils + cogsAfterFils - cogsRefAfterFils
    : onHandCurrentFils;

  const transferRows = collectTransferItemRows(rawData);
  const pendingTransferIds = new Set();
  let inTransitFils = 0;
  let inTransitMeters = 0;

  for (const sti of transferRows) {
    if (!sti || sti.status !== "pending") continue;
    if (!matchesBranch(sti.from_branch_id, normalizedBranchId)) continue;

    if (sti.transfer_id !== undefined && sti.transfer_id !== null) {
      pendingTransferIds.add(sti.transfer_id);
    }
    const meters = parsePositiveNum(sti.meters);
    const cost =
      parsePositiveNum(sti.cost_per_meter) ||
      parsePositiveNum(sti.snapshot_cost_per_meter);
    inTransitMeters += meters;
    inTransitFils += toFils(meters * cost);
  }

  inTransitMeters = Math.round(inTransitMeters * 1000) / 1000;
  const inTransitCount = pendingTransferIds.size;

  // 7. Clearing account 3900 = V_onHand + V_inTransit + COGS_net
  const clearing3900PeriodFils =
    onHandFils + inTransitFils + cogsNetPeriodFils;
  const clearing3900CumFils = onHandFils + inTransitFils + cogsNetCumFils;

  // 8. Build 15-Account Double-Entry Trial Balance
  const signedByCode = {
    1110: deltaCash.Cash,
    1120: deltaCash["K-Net"],
    1130: deltaCash["Visa/Master"],
    1140: deltaCash.Link,
    1150: deltaCash.Cheque,
    1210: deltaArFils,
    1310: onHandFils,
    1320: inTransitFils,
    2110: -deltaOverpayFils,
    3900: -clearing3900PeriodFils,
    4110: -grossSalesPeriodFils,
    4120: discountsPeriodFils,
    4130: returnsPeriodFils,
    5110: cogsNetPeriodFils,
    5990: roundingVariancePeriodFils,
  };

  let totalDebitFils = 0;
  let totalCreditFils = 0;

  const trialBalanceAccounts = CHART_OF_ACCOUNTS.map((acct) => {
    const signed = signedByCode[acct.code] || 0;
    const debitFils = signed > 0 ? signed : 0;
    const creditFils = signed < 0 ? -signed : 0;
    totalDebitFils += debitFils;
    totalCreditFils += creditFils;

    return {
      ...acct,
      signed_fils: signed,
      debit_fils: debitFils,
      credit_fils: creditFils,
      debit: fromFils(debitFils),
      credit: fromFils(creditFils),
      debit_formatted: formatFils(debitFils),
      credit_formatted: formatFils(creditFils),
    };
  });

  const imbalanceFils = totalDebitFils - totalCreditFils;
  const isBalanced = imbalanceFils === 0;

  // 9. Income Statement Metrics
  const netRevenueFils =
    grossSalesPeriodFils - discountsPeriodFils - returnsPeriodFils;
  const grossProfitFils = netRevenueFils - cogsNetPeriodFils;
  const grossMarginPct =
    netRevenueFils !== 0
      ? Math.round((grossProfitFils / netRevenueFils) * 10000) / 100
      : 0;
  const netOperatingProfitFils = grossProfitFils - roundingVariancePeriodFils;

  const netRevenueCumFils =
    grossSalesCumFils - discountsCumFils - returnsCumFils;
  const cumulativeNetProfitFils =
    netRevenueCumFils - cogsNetCumFils - roundingVarianceCumFils;

  // 10. Invoice Line Mismatch Check (supports DB precomputed list or rawData items)
  let mismatchedInvoices = [];
  if (Array.isArray(rawData.invoice_line_mismatches)) {
    mismatchedInvoices = rawData.invoice_line_mismatches;
  } else {
    for (const inv of finalizedInvoices) {
      if (inv.effMs > endMs) continue;
      if (!lineSumByInvoiceId.has(inv.id)) continue;
      const linesFils = lineSumByInvoiceId.get(inv.id) || 0;
      const diffFils = Math.abs(inv.netFils - linesFils);
      if (diffFils > 1) {
        mismatchedInvoices.push({
          invoice_id: inv.id,
          invoice_number: inv.invoice_number,
          diff_fils: diffFils,
        });
      }
    }
  }
  const mismatchTotalFils = mismatchedInvoices.reduce(
    (s, m) => s + (m.diff_fils ?? Math.abs(toFils(m.total_amount) - toFils(m.lines_total))),
    0,
  );

  // 11. Automated Audit Checks (7 Checks)
  const netChequeAsOfFils = pAsOf.Cheque - chequeRefundAsOfFils;
  const chequeCheckActive = netChequeAsOfFils !== 0 || chequePeriodCount > 0;
  const chequeCountForAudit =
    netChequeAsOfFils !== 0 ? chequeAsOfCount : chequePeriodCount;
  const chequeAmountForAuditFils =
    netChequeAsOfFils !== 0 ? netChequeAsOfFils : pPeriod.Cheque;

  const auditChecks = [
    {
      id: "trial_balance_equilibrium",
      severity: isBalanced ? "ok" : "error",
      title_en: "Trial Balance Equilibrium (Debits = Credits)",
      title_ar: "توازن ميزان المراجعة (المدين = الدائن)",
      title_fa: "توازن تراز آزمایشی (بدهکار = بستانکار)",
      count: isBalanced ? 0 : 1,
      amount_fils: imbalanceFils,
      amount: fromFils(imbalanceFils),
      details: isBalanced
        ? `Double-entry equilibrium verified: ${formatFils(totalDebitFils)} KWD debits === ${formatFils(totalCreditFils)} KWD credits.`
        : `Imbalance detected: ${formatFils(imbalanceFils)} KWD.`,
    },
    {
      id: "zero_cost_inventory",
      severity: zeroCostInventoryCount > 0 ? "warning" : "ok",
      title_en: "In-Stock / Reserved Items With Zero Cost",
      title_ar: "أصناف مخزون بتكلفة متر صفرية أو غير مسجلة",
      title_fa: "اقلام موجودی با قیمت خرید صفر",
      count: zeroCostInventoryCount,
      amount_fils: zeroCostInventoryRetailFils,
      amount: fromFils(zeroCostInventoryRetailFils),
      details:
        zeroCostInventoryCount > 0
          ? `${zeroCostInventoryCount} active inventory item(s) have cost_per_meter <= 0 (retail value ${formatFils(zeroCostInventoryRetailFils)} KWD).`
          : "All active inventory items have positive cost_per_meter.",
    },
    {
      id: "zero_cost_sales_lines",
      severity: zeroCostSalesLineCount > 0 ? "warning" : "ok",
      title_en: "Period Sales Lines With Zero Cost Snapshot",
      title_ar: "بنود مبيعات الفترة بتكلفة صفرية",
      title_fa: "اقلام فروش دوره با بهای تمام‌شده صفر",
      count: zeroCostSalesLineCount,
      amount_fils: zeroCostSalesRevenueFils,
      amount: fromFils(zeroCostSalesRevenueFils),
      details:
        zeroCostSalesLineCount > 0
          ? `${zeroCostSalesLineCount} sold line item(s) in the period had cost_per_meter_snapshot <= 0 (revenue ${formatFils(zeroCostSalesRevenueFils)} KWD).`
          : "All period sales lines carry positive cost snapshots.",
    },
    {
      id: "in_transit_stock",
      severity: inTransitCount > 0 ? "warning" : "ok",
      title_en: "Pending Inter-Branch Stock Transfers (In Transit)",
      title_ar: "تحويلات مخزون معلقة بين الفروع (بضاعة في الطريق)",
      title_fa: "انتقالات بین شعبه‌ای در انتظار دریافت",
      count: inTransitCount,
      amount_fils: inTransitFils,
      amount: fromFils(inTransitFils),
      details:
        inTransitCount > 0
          ? `${inTransitCount} pending transfer(s) totaling ${inTransitMeters.toFixed(3)} m (${formatFils(inTransitFils)} KWD) in transit.`
          : "No pending inter-branch stock transfers.",
    },
    {
      id: "cheques_under_collection",
      severity: chequeCheckActive ? "warning" : "ok",
      title_en: "Cheques Under Collection (Unverified Clearance)",
      title_ar: "شيكات برسم التحصيل تتطلب مطابقة بنكية",
      title_fa: "چک‌های در جریان وصول نیازمند تطبیق بانکی",
      count: chequeCountForAudit,
      amount_fils: chequeAmountForAuditFils,
      amount: fromFils(chequeAmountForAuditFils),
      details: chequeCheckActive
        ? `${chequeCountForAudit} cheque payment(s) totaling ${formatFils(chequeAmountForAuditFils)} KWD recorded under account 1150.`
        : "No cheques under collection.",
    },
    {
      id: "historical_inventory_edits",
      severity:
        period.isHistoricalAsOf && updatedAfterEndCount > 0 ? "warning" : "ok",
      title_en: "Post-Period Inventory Modifications (Historical As-Of)",
      title_ar: "تعديلات على المخزون بعد تاريخ الإقفال التاريخي",
      title_fa: "تغییرات موجودی پس از تاریخ پایان دوره",
      count: period.isHistoricalAsOf ? updatedAfterEndCount : 0,
      amount_fils: period.isHistoricalAsOf ? updatedAfterEndValueFils : 0,
      amount: fromFils(period.isHistoricalAsOf ? updatedAfterEndValueFils : 0),
      details: !period.isHistoricalAsOf
        ? "Current-date report uses live perpetual inventory valuation."
        : updatedAfterEndCount > 0
          ? `${updatedAfterEndCount} inventory item(s) were created or updated after ${period.endYmd}; reconstructed as-of valuation should be reviewed.`
          : `Historical inventory as of ${period.endYmd} reconstructed cleanly with no post-period edits.`,
    },
    {
      id: "invoice_line_mismatch",
      severity: mismatchedInvoices.length > 0 ? "error" : "ok",
      title_en: "Invoice Header vs Line-Item Total Mismatch",
      title_ar: "عدم تطابق إجمالي الفاتورة مع مجموع البنود",
      title_fa: "عدم تطابق جمع فاکتور با مجموع اقلام",
      count: mismatchedInvoices.length,
      amount_fils: mismatchTotalFils,
      amount: fromFils(mismatchTotalFils),
      details:
        mismatchedInvoices.length > 0
          ? `${mismatchedInvoices.length} finalized invoice(s) have total_amount differing from SUM(invoice_items.total_price) by > 0.001 KWD.`
          : "All finalized invoices reconcile cleanly against their line items.",
    },
  ];

  // 12. Balance Sheet As-Of Packaging
  const cashByMethod = {};
  for (const method of PAYMENT_METHODS) {
    const code = PAYMENT_METHOD_ACCOUNT_MAP[method];
    const acct = CHART_OF_ACCOUNTS.find((a) => a.code === code);
    cashByMethod[method] = {
      code,
      name_ar: acct.name_ar,
      name_en: acct.name_en,
      collected_fils: pAsOf[method],
      collected: fromFils(pAsOf[method]),
      refunded_fils: rpAsOf[method],
      refunded: fromFils(rpAsOf[method]),
      net_fils: cashAsOf[method],
      net: fromFils(cashAsOf[method]),
      period_delta_fils: deltaCash[method],
      period_delta: fromFils(deltaCash[method]),
    };
  }

  const inventoryTotalFils = onHandFils + inTransitFils;
  const totalAssetsFils =
    totalCashAsOfFils + arEndFils + inventoryTotalFils;
  const totalLiabilitiesFils = overpayEndFils;
  const netOperationalEquityFils = totalAssetsFils - totalLiabilitiesFils;
  const balanceSheetBalanced =
    totalAssetsFils ===
    totalLiabilitiesFils + cumulativeNetProfitFils + clearing3900CumFils;

  const proofLhsFils =
    totalDeltaCashFils +
    deltaArFils -
    deltaOverpayFils +
    discountsPeriodFils +
    returnsPeriodFils +
    roundingVariancePeriodFils -
    grossSalesPeriodFils;

  const scopeLabel = normalizedBranchId ? "branch" : "consolidated";
  const resolvedBranchName = normalizedBranchId
    ? branchName || `Branch #${normalizedBranchId}`
    : "جميع الفروع (موحد) / Consolidated";

  return {
    meta: {
      store_name: tenant?.name || "",
      tenant_name: tenant?.name || "",
      tenant_slug: tenant?.slug || "",
      schema: tenant?.db_schema || "",
      currency: "KWD",
      precision_decimals: 3,
      timezone: "Asia/Kuwait",
      start_date: period.startYmd,
      end_date: period.endYmd,
      as_of_date: period.endYmd,
      start_utc: period.startUtc.toISOString(),
      end_utc: period.endUtc.toISOString(),
      branch_id: normalizedBranchId,
      branch_name: resolvedBranchName,
      scope: scopeLabel,
      today_kuwait: period.todayKuwait,
      is_historical_as_of: period.isHistoricalAsOf,
      valuation_method: period.isHistoricalAsOf
        ? "reconstructed_as_of"
        : "current_live",
      accounting_standard: "IFRS / Kuwait MOCI Qayd",
      generated_at: new Date().toISOString(),
    },

    trial_balance: {
      accounts: trialBalanceAccounts,
      rows: trialBalanceAccounts,
      total_debit_fils: totalDebitFils,
      total_credit_fils: totalCreditFils,
      total_debit: fromFils(totalDebitFils),
      total_credit: fromFils(totalCreditFils),
      total_debit_formatted: formatFils(totalDebitFils),
      total_credit_formatted: formatFils(totalCreditFils),
      imbalance_fils: imbalanceFils,
      imbalance: fromFils(imbalanceFils),
      is_balanced: isBalanced,
    },

    income_statement: {
      gross_sales_fils: grossSalesPeriodFils,
      gross_sales: fromFils(grossSalesPeriodFils),
      sales_discounts_fils: discountsPeriodFils,
      sales_discounts: fromFils(discountsPeriodFils),
      sales_returns_fils: returnsPeriodFils,
      sales_returns: fromFils(returnsPeriodFils),
      net_revenue_fils: netRevenueFils,
      net_revenue: fromFils(netRevenueFils),
      cogs_sold_fils: cogsSoldPeriodFils,
      cogs_sold: fromFils(cogsSoldPeriodFils),
      cost_of_sales_gross: fromFils(cogsSoldPeriodFils),
      cogs_returned_fils: cogsReturnedPeriodFils,
      cogs_returned: fromFils(cogsReturnedPeriodFils),
      cost_of_sales_returns: fromFils(cogsReturnedPeriodFils),
      cost_of_sales_fils: cogsNetPeriodFils,
      cost_of_sales: fromFils(cogsNetPeriodFils),
      cost_of_sales_net: fromFils(cogsNetPeriodFils),
      gross_profit_fils: grossProfitFils,
      gross_profit: fromFils(grossProfitFils),
      gross_margin_pct: grossMarginPct,
      payment_rounding_variance_fils: roundingVariancePeriodFils,
      payment_rounding_variance: fromFils(roundingVariancePeriodFils),
      net_operating_profit_fils: netOperatingProfitFils,
      net_operating_profit: fromFils(netOperatingProfitFils),
      invoice_count: periodInvoiceCount,
      invoices_count: periodInvoiceCount,
      refund_count: periodRefundCount,
      refunds_count: periodRefundCount,
      total_meters_sold: Math.round(periodMetersSold * 1000) / 1000,
      total_meters_returned: Math.round(periodMetersReturned * 1000) / 1000,
      lines: [
        {
          key: "gross_sales",
          code: "4110",
          label_ar: "إجمالي المبيعات",
          label_en: "Gross Sales Revenue",
          xbrl_tag: "ifrs-full:Revenue",
          amount_fils: grossSalesPeriodFils,
          amount: fromFils(grossSalesPeriodFils),
        },
        {
          key: "sales_discounts",
          code: "4120",
          label_ar: "خصم مسموح به",
          label_en: "Sales Discounts Allowed",
          xbrl_tag: "ifrs-full:Revenue",
          amount_fils: -discountsPeriodFils,
          amount: fromFils(-discountsPeriodFils),
        },
        {
          key: "sales_returns",
          code: "4130",
          label_ar: "مردودات ومسموحات المبيعات",
          label_en: "Sales Returns & Allowances",
          xbrl_tag: "ifrs-full:Revenue",
          amount_fils: -returnsPeriodFils,
          amount: fromFils(-returnsPeriodFils),
        },
        {
          key: "net_revenue",
          code: "4110-4130",
          label_ar: "صافي الإيرادات",
          label_en: "Net Revenue",
          xbrl_tag: "ifrs-full:Revenue",
          amount_fils: netRevenueFils,
          amount: fromFils(netRevenueFils),
          is_subtotal: true,
        },
        {
          key: "cost_of_sales",
          code: "5110",
          label_ar: "تكلفة البضاعة المباعة (صافي)",
          label_en: "Cost of Sales (Net)",
          xbrl_tag: "ifrs-full:CostOfSales",
          amount_fils: cogsNetPeriodFils,
          amount: fromFils(cogsNetPeriodFils),
        },
        {
          key: "gross_profit",
          code: "GP",
          label_ar: "مجمل الربح",
          label_en: "Gross Profit",
          xbrl_tag: "ifrs-full:GrossProfit",
          amount_fils: grossProfitFils,
          amount: fromFils(grossProfitFils),
          gross_margin_pct: grossMarginPct,
          is_subtotal: true,
        },
        {
          key: "payment_rounding_variance",
          code: "5990",
          label_ar: "فروقات التقريب والصندوق",
          label_en: "Payment Rounding & Cash Variance",
          xbrl_tag: "ifrs-full:OtherExpenseByFunction",
          amount_fils: roundingVariancePeriodFils,
          amount: fromFils(roundingVariancePeriodFils),
        },
        {
          key: "net_operating_profit",
          code: "NOP",
          label_ar: "صافي الربح التشغيلي",
          label_en: "Net Operating Profit",
          xbrl_tag: "ifrs-full:ProfitLossFromOperatingActivities",
          amount_fils: netOperatingProfitFils,
          amount: fromFils(netOperatingProfitFils),
          is_total: true,
        },
      ],
    },

    balance_sheet: {
      as_of_date: period.endYmd,
      as_of_utc: period.endUtc.toISOString(),
      cash_and_bank: {
        cash: fromFils(cashAsOf.Cash),
        knet: fromFils(cashAsOf["K-Net"]),
        card: fromFils(cashAsOf["Visa/Master"]),
        link: fromFils(cashAsOf.Link),
        cheque: fromFils(cashAsOf.Cheque),
        total_fils: totalCashAsOfFils,
        total: fromFils(totalCashAsOfFils),
        by_method: cashByMethod,
        period_delta_fils: totalDeltaCashFils,
        period_delta: fromFils(totalDeltaCashFils),
      },
      accounts_receivable: {
        total_fils: arEndFils,
        total: fromFils(arEndFils),
        opening_fils: arBeforeFils,
        opening: fromFils(arBeforeFils),
        period_delta_fils: deltaArFils,
        period_delta: fromFils(deltaArFils),
        open_count: openDebtors.length,
        open_invoices_count: openDebtors.length,
        aging_buckets: agingBuckets,
        aging: {
          current_0_30: agingBuckets["0-30"].amount,
          days_31_60: agingBuckets["31-60"].amount,
          days_61_90: agingBuckets["61-90"].amount,
          over_90: agingBuckets["90+"].amount,
        },
        open_invoices: openDebtors.slice(0, 50),
        top_debtors: openDebtors.slice(0, 50).map((d) => ({
          ...d,
          phone: d.customer_phone,
          open_invoices_count: 1,
        })),
      },
      inventory: {
        valuation_method: period.isHistoricalAsOf
          ? "reconstructed_as_of"
          : "current_live",
        is_historical_as_of: period.isHistoricalAsOf,
        on_hand_current_fils: onHandCurrentFils,
        on_hand_current: fromFils(onHandCurrentFils),
        on_hand_fils: onHandFils,
        on_hand: fromFils(onHandFils),
        on_hand_value: fromFils(onHandFils),
        on_hand_count: onHandCount,
        on_hand_meters: onHandMeters,
        reserved_value: fromFils(reservedCurrentFils),
        in_transit_fils: inTransitFils,
        in_transit: fromFils(inTransitFils),
        in_transit_value: fromFils(inTransitFils),
        in_transit_count: inTransitCount,
        in_transit_meters: inTransitMeters,
        total_fils: inventoryTotalFils,
        total: fromFils(inventoryTotalFils),
        total_inventory_value: fromFils(inventoryTotalFils),
        zero_cost_count: zeroCostInventoryCount,
        zero_cost_items_count: zeroCostInventoryCount,
        cogs_after_fils: cogsAfterFils,
        cogs_after: fromFils(cogsAfterFils),
        cogs_ref_after_fils: cogsRefAfterFils,
        cogs_ref_after: fromFils(cogsRefAfterFils),
        updated_after_end_count: period.isHistoricalAsOf
          ? updatedAfterEndCount
          : 0,
      },
      customer_overpayments: {
        total_fils: overpayEndFils,
        total: fromFils(overpayEndFils),
        opening_fils: overpayBeforeFils,
        opening: fromFils(overpayBeforeFils),
        period_delta_fils: deltaOverpayFils,
        period_delta: fromFils(deltaOverpayFils),
      },
      operational_clearing_3900: {
        period_fils: clearing3900PeriodFils,
        period: fromFils(clearing3900PeriodFils),
        cumulative_fils: clearing3900CumFils,
        cumulative: fromFils(clearing3900CumFils),
      },
      inventory_clearing: fromFils(clearing3900CumFils),
      total_assets_fils: totalAssetsFils,
      total_assets: fromFils(totalAssetsFils),
      total_operational_assets: fromFils(totalAssetsFils),
      total_liabilities_fils: totalLiabilitiesFils,
      total_liabilities: fromFils(totalLiabilitiesFils),
      net_operational_equity_fils: netOperationalEquityFils,
      net_operational_equity: fromFils(netOperationalEquityFils),
      cumulative_net_profit_fils: cumulativeNetProfitFils,
      cumulative_net_profit: fromFils(cumulativeNetProfitFils),
      is_balanced: balanceSheetBalanced,
    },

    period_summary: {
      collections_period_fils: totalPPeriodFils,
      collections_period: fromFils(totalPPeriodFils),
      refunds_paid_period_fils: totalRpPeriodFils,
      refunds_paid_period: fromFils(totalRpPeriodFils),
      net_cash_movement_fils: totalDeltaCashFils,
      net_cash_movement: fromFils(totalDeltaCashFils),
      delta_ar_fils: deltaArFils,
      delta_ar: fromFils(deltaArFils),
      delta_overpayments_fils: deltaOverpayFils,
      delta_overpayments: fromFils(deltaOverpayFils),
      proof_lhs_fils: proofLhsFils,
    },

    audit_checks: auditChecks,
  };
};

const safeSelect = async (sql, replacements, fallback = []) => {
  try {
    return await sequelize.query(sql, {
      replacements,
      type: QueryTypes.SELECT,
    });
  } catch (err) {
    if (err?.original?.code === "42P01" || err?.parent?.code === "42P01") {
      return fallback;
    }
    throw err;
  }
};

/**
 * Fetches tenant PostgreSQL records within strict Kuwait UTC+3 period bounds
 * and builds deterministic integer-fils IFRS / Kuwait MOCI Qayd financial statements.
 */
export const getFinancialStatements = async ({
  schema,
  tenant,
  user,
  startDate,
  endDate,
  branchId,
}) => {
  if (!schema || !SCHEMA_RE.test(schema)) {
    throw createHttpError(400, "Invalid tenant schema.");
  }
  if (!user || !["store_owner", "branch_manager"].includes(user.role)) {
    throw createHttpError(
      403,
      "Access denied. You do not have permission to view financial statements.",
    );
  }

  let targetBranchId = null;
  if (user.role === "branch_manager") {
    if (!user.branch_id) {
      throw createHttpError(403, "Branch manager is not assigned to a branch.");
    }
    targetBranchId = Number(user.branch_id);
  } else if (
    branchId !== undefined &&
    branchId !== null &&
    branchId !== "" &&
    String(branchId) !== "all" &&
    String(branchId) !== "null"
  ) {
    const parsed = Number.parseInt(String(branchId).trim(), 10);
    if (!/^\d+$/.test(String(branchId).trim()) || !Number.isInteger(parsed) || parsed <= 0) {
      throw createHttpError(400, "Invalid branchId parameter.");
    }
    targetBranchId = parsed;
  }

  const period = resolveAccountingPeriod(startDate, endDate);
  const replacements = {
    startUtc: period.startUtc,
    endUtc: period.endUtc,
    ...(targetBranchId ? { branchId: targetBranchId } : {}),
  };

  const invBranchSql = targetBranchId ? "AND inv.branch_id = :branchId" : "";
  const refundBranchSql = targetBranchId ? "AND r.branch_id = :branchId" : "";
  const itemBranchSql = targetBranchId ? "AND ii.branch_id = :branchId" : "";
  const transferBranchSql = targetBranchId
    ? "AND st.from_branch_id = :branchId"
    : "";

  const branchPromise = targetBranchId
    ? sequelize.query(
        `SELECT id, name FROM "${schema}".branches WHERE id = :branchId`,
        { replacements: { branchId: targetBranchId }, type: QueryTypes.SELECT },
      )
    : Promise.resolve([]);

  const [
    branchRows,
    invoices,
    invoicePayments,
    invoiceItems,
    refunds,
    refundItems,
    refundPayments,
    inventoryItems,
    stockTransfers,
    invoiceLineMismatches,
    prePeriodSoldRows,
    prePeriodRefundedRows,
  ] = await Promise.all([
    branchPromise,
    sequelize.query(
      `
      SELECT
        inv.id,
        inv.invoice_number,
        inv.customer_id,
        inv.branch_id,
        inv.total_amount,
        inv.total_discount,
        inv.status,
        inv.created_at,
        inv.converted_at,
        COALESCE(inv.converted_at, inv.created_at) AS effective_at,
        c.full_name AS customer_name,
        c.phone AS customer_phone,
        b.name AS branch_name
      FROM "${schema}".invoices inv
      LEFT JOIN "${schema}".customers c ON c.id = inv.customer_id
      LEFT JOIN "${schema}".branches b ON b.id = inv.branch_id
      WHERE inv.status NOT IN ('Proforma', 'Void')
        ${invBranchSql}
      ORDER BY inv.id ASC
      `,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query(
      `
      SELECT
        ip.id,
        ip.invoice_id,
        ip.method,
        ip.amount,
        ip.created_at
      FROM "${schema}".invoice_payments ip
      INNER JOIN "${schema}".invoices inv ON inv.id = ip.invoice_id
      WHERE inv.status NOT IN ('Proforma', 'Void')
        AND ip.created_at <= :endUtc
        ${invBranchSql}
      ORDER BY ip.id ASC
      `,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query(
      `
      SELECT
        it.id,
        it.invoice_id,
        it.inventory_item_id,
        it.meters,
        it.quantity,
        it.cost_per_meter_snapshot,
        it.total_price
      FROM "${schema}".invoice_items it
      INNER JOIN "${schema}".invoices inv ON inv.id = it.invoice_id
      WHERE inv.status NOT IN ('Proforma', 'Void')
        AND COALESCE(inv.converted_at, inv.created_at) >= :startUtc
        ${period.isHistoricalAsOf ? "" : "AND COALESCE(inv.converted_at, inv.created_at) <= :endUtc"}
        ${invBranchSql}
      ORDER BY it.id ASC
      `,
      { replacements, type: QueryTypes.SELECT },
    ),
    safeSelect(
      `
      SELECT
        r.id,
        r.invoice_id,
        r.refund_number,
        r.total_amount,
        r.status,
        r.branch_id,
        r.created_at
      FROM "${schema}".refunds r
      WHERE r.status = 'Completed'
        ${period.isHistoricalAsOf ? "" : "AND r.created_at <= :endUtc"}
        ${refundBranchSql}
      ORDER BY r.id ASC
      `,
      replacements,
    ),
    safeSelect(
      `
      SELECT
        ri.id,
        ri.refund_id,
        ri.invoice_item_id,
        ri.inventory_item_id,
        ri.meters,
        ri.quantity_refunded,
        ri.amount_refunded,
        ri.cost_per_meter_snapshot,
        COALESCE(NULLIF(ri.cost_per_meter_snapshot, 0), it.cost_per_meter_snapshot, 0) AS effective_cost_per_meter
      FROM "${schema}".refund_items ri
      INNER JOIN "${schema}".refunds r ON r.id = ri.refund_id
      LEFT JOIN "${schema}".invoice_items it ON it.id = ri.invoice_item_id
      WHERE r.status = 'Completed'
        AND r.created_at >= :startUtc
        ${period.isHistoricalAsOf ? "" : "AND r.created_at <= :endUtc"}
        ${refundBranchSql}
      ORDER BY ri.id ASC
      `,
      replacements,
    ),
    safeSelect(
      `
      SELECT
        rp.id,
        rp.refund_id,
        rp.method,
        rp.amount,
        rp.created_at
      FROM "${schema}".refund_payments rp
      INNER JOIN "${schema}".refunds r ON r.id = rp.refund_id
      WHERE r.status = 'Completed'
        AND r.created_at <= :endUtc
        ${refundBranchSql}
      ORDER BY rp.id ASC
      `,
      replacements,
    ),
    sequelize.query(
      `
      SELECT
        ii.id,
        ii.branch_id,
        ii.length_m,
        ii.quantity,
        ii.cost_per_meter,
        ii.price_per_meter,
        ii.status,
        ii.created_at,
        ii.updated_at
      FROM "${schema}".inventory_items ii
      WHERE (
        ii.status IN ('In Stock', 'Reserved')
        ${period.isHistoricalAsOf ? "OR ii.updated_at > :endUtc OR ii.created_at > :endUtc" : ""}
      )
        ${itemBranchSql}
      ORDER BY ii.id ASC
      `,
      { replacements, type: QueryTypes.SELECT },
    ),
    safeSelect(
      `
      SELECT
        st.id AS transfer_id,
        st.transfer_number,
        st.from_branch_id,
        st.to_branch_id,
        st.status,
        st.created_at,
        sti.id AS id,
        sti.meters,
        sti.cost_per_meter,
        sti.item_snapshot->>'cost_per_meter' AS snapshot_cost_per_meter
      FROM "${schema}".stock_transfers st
      INNER JOIN "${schema}".stock_transfer_items sti ON sti.transfer_id = st.id
      WHERE st.status = 'pending'
        ${transferBranchSql}
      ORDER BY st.id ASC, sti.id ASC
      `,
      replacements,
    ),
    sequelize.query(
      `
      SELECT
        inv.id AS invoice_id,
        inv.invoice_number,
        inv.total_amount,
        COALESCE(SUM(it.total_price), 0) AS lines_total
      FROM "${schema}".invoices inv
      LEFT JOIN "${schema}".invoice_items it ON it.invoice_id = inv.id
      WHERE inv.status NOT IN ('Proforma', 'Void')
        AND COALESCE(inv.converted_at, inv.created_at) <= :endUtc
        ${invBranchSql}
      GROUP BY inv.id, inv.invoice_number, inv.total_amount
      HAVING ABS(inv.total_amount - COALESCE(SUM(it.total_price), 0)) > 0.001
      ORDER BY inv.id ASC
      `,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query(
      `
      SELECT
        COALESCE(SUM(ROUND(
          (COALESCE(it.cost_per_meter_snapshot, 0) * COALESCE(it.meters, 0) * COALESCE(it.quantity, 1)) * 1000
        )::bigint), 0)::bigint AS sold_fils
      FROM "${schema}".invoice_items it
      INNER JOIN "${schema}".invoices inv ON inv.id = it.invoice_id
      WHERE inv.status NOT IN ('Proforma', 'Void')
        AND COALESCE(inv.converted_at, inv.created_at) < :startUtc
        ${invBranchSql}
      `,
      { replacements, type: QueryTypes.SELECT },
    ),
    safeSelect(
      `
      SELECT
        COALESCE(SUM(ROUND(
          (COALESCE(NULLIF(ri.cost_per_meter_snapshot, 0), it.cost_per_meter_snapshot, 0) * COALESCE(ri.meters, 0) * COALESCE(ri.quantity_refunded, 1)) * 1000
        )::bigint), 0)::bigint AS returned_fils
      FROM "${schema}".refund_items ri
      INNER JOIN "${schema}".refunds r ON r.id = ri.refund_id
      LEFT JOIN "${schema}".invoice_items it ON it.id = ri.invoice_item_id
      WHERE r.status = 'Completed'
        AND r.created_at < :startUtc
        ${refundBranchSql}
      `,
      replacements,
      [{ returned_fils: 0 }],
    ),
  ]);

  if (targetBranchId && branchRows.length === 0) {
    throw createHttpError(404, "Branch not found.");
  }

  return buildFinancialStatementsFromRawData(
    {
      invoices,
      invoice_payments: invoicePayments,
      invoice_items: invoiceItems,
      refunds,
      refund_items: refundItems,
      refund_payments: refundPayments,
      inventory_items: inventoryItems,
      stock_transfer_items: stockTransfers,
      invoice_line_mismatches: invoiceLineMismatches,
      pre_period_cogs: {
        sold_fils: Number(prePeriodSoldRows?.[0]?.sold_fils || 0),
        returned_fils: Number(prePeriodRefundedRows?.[0]?.returned_fils || 0),
      },
    },
    {
      startDate: period.startYmd,
      endDate: period.endYmd,
      branchId: targetBranchId,
      branchName: branchRows[0]?.name || undefined,
      tenant: tenant || { db_schema: schema },
    },
  );
};
