import { QueryTypes } from "sequelize";
import sequelize from "../../config/database.js";
import Branch from "../store/branch.model.js";
import logger from "../../utils/logger.js";
import { KUWAIT_TIMEZONE } from "../../utils/kuwaitTime.js";
import {
  resolveArabicInvoiceItemName,
  toArabicPaymentMethod,
} from "../../utils/arabicInvoiceLocalization.js";
import {
  escapeHtml,
  isEmailConfigured,
  isValidEmail,
  normalizeEmail,
  sendEmail,
} from "../../utils/email.service.js";
import { generateShiftSummaryPDF } from "../../utils/shiftSummaryPdf.js";
import { enqueueTransactionalDocument } from "../../queues/whatsapp.queue.js";
import { isRedisEnabled } from "../../config/redis.js";

const KUWAIT_OFFSET_MS = 3 * 60 * 60 * 1000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const SCHEMA_RE = /^[a-zA-Z0-9_]+$/;
const KNOWN_METHODS = ["Cash", "K-Net", "Visa/Master", "Link", "Cheque"];

const round3 = (v) => Math.round((Number(v) || 0) * 1000) / 1000;
const formatKwd = (v) => round3(v).toFixed(3);
const formatMeters = (v) => (Number(v) || 0).toFixed(2);

export const getTodayKuwaitYmd = (now = new Date()) => {
  const shifted = new Date(now.getTime() + KUWAIT_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
};

/**
 * Resolves a Kuwait local date + optional HH:MM start/end shift window into UTC Date bounds.
 * Supports overnight shifts (when end_time < start_time, extends into next day).
 */
export const resolveShiftWindow = ({
  date,
  start_time,
  end_time,
  now = new Date(),
} = {}) => {
  const ymd = date && DATE_RE.test(String(date).trim())
    ? String(date).trim()
    : getTodayKuwaitYmd(now);

  const [year, month, day] = ymd.split("-").map(Number);

  const startStr =
    start_time && TIME_RE.test(String(start_time).trim())
      ? String(start_time).trim()
      : "00:00";
  const endStr =
    end_time && TIME_RE.test(String(end_time).trim())
      ? String(end_time).trim()
      : "23:59";

  const [sh, sm] = startStr.split(":").map(Number);
  const [eh, em] = endStr.split(":").map(Number);

  const startUtcMs =
    Date.UTC(year, month - 1, day, sh, sm, 0, 0) - KUWAIT_OFFSET_MS;
  let endUtcMs =
    Date.UTC(year, month - 1, day, eh, em, 59, 999) - KUWAIT_OFFSET_MS;

  if (endUtcMs < startUtcMs) {
    // Overnight shift crossing midnight
    endUtcMs += 24 * 60 * 60 * 1000;
  }

  return {
    date: ymd,
    start_time: startStr,
    end_time: endStr,
    startUtc: new Date(startUtcMs),
    endUtc: new Date(endUtcMs),
  };
};

export const buildCashReconciliation = (expectedCash, rawCountedCash) => {
  if (
    rawCountedCash === undefined ||
    rawCountedCash === null ||
    rawCountedCash === ""
  ) {
    return null;
  }
  const counted = Number.parseFloat(String(rawCountedCash));
  if (!Number.isFinite(counted) || counted < 0) return null;
  const expected = round3(expectedCash);
  const countedRounded = round3(counted);
  return {
    expected_cash: expected,
    counted_cash: countedRounded,
    variance: round3(countedRounded - expected),
  };
};

export const computeShiftSummaryData = async ({
  schema,
  tenant,
  user,
  date,
  start_time,
  end_time,
  branch_id,
  counted_cash,
}) => {
  if (!SCHEMA_RE.test(schema)) {
    const err = new Error("Invalid tenant schema.");
    err.statusCode = 400;
    throw err;
  }

  const win = resolveShiftWindow({ date, start_time, end_time });

  let targetBranchId = null;
  if (user.role === "store_owner") {
    if (branch_id && String(branch_id) !== "all" && String(branch_id) !== "null") {
      const parsed = Number.parseInt(branch_id, 10);
      if (Number.isInteger(parsed) && parsed > 0) targetBranchId = parsed;
    }
  } else {
    targetBranchId = user.branch_id || null;
  }

  let branchRecord = null;
  if (targetBranchId) {
    branchRecord = await Branch.schema(schema).findByPk(targetBranchId);
  } else {
    branchRecord = await Branch.schema(schema).findOne({
      where: { is_main: true },
    });
  }

  const branchFilterSql = targetBranchId ? "AND inv.branch_id = :branchId" : "";
  const refundBranchFilterSql = targetBranchId ? "AND r.branch_id = :branchId" : "";
  const replacements = {
    startUtc: win.startUtc,
    endUtc: win.endUtc,
    ...(targetBranchId ? { branchId: targetBranchId } : {}),
  };
  const qOpts = { replacements, type: QueryTypes.SELECT };

  const [
    [salesRow = {}],
    [proformaRow = {}],
    paymentRows,
    [outstandingRow = {}],
    [refundSummaryRow = {}],
    refundMethodRows,
    itemRows,
    staffRows,
  ] = await Promise.all([
    sequelize.query(
      `
      SELECT
        COUNT(inv.id)::int AS invoices_count,
        COUNT(*) FILTER (WHERE inv.status = 'Paid')::int AS paid_count,
        COUNT(*) FILTER (WHERE inv.status = 'Partially Paid')::int AS partial_count,
        COUNT(*) FILTER (WHERE inv.status = 'Unpaid')::int AS unpaid_count,
        COUNT(*) FILTER (WHERE inv.status IN ('Refunded', 'Partially Refunded'))::int AS refunded_invoice_count,
        COALESCE(SUM(inv.total_amount), 0) AS net_sales,
        COALESCE(SUM(inv.total_discount), 0) AS total_discount,
        COALESCE(SUM(inv.total_meters), 0) AS total_meters
      FROM "${schema}".invoices inv
      WHERE inv.created_at BETWEEN :startUtc AND :endUtc
        AND inv.status NOT IN ('Proforma', 'Void')
        ${branchFilterSql}
      `,
      qOpts,
    ),
    sequelize.query(
      `
      SELECT
        COUNT(inv.id)::int AS proforma_count,
        COALESCE(SUM(inv.total_amount), 0) AS proforma_total
      FROM "${schema}".invoices inv
      WHERE inv.created_at BETWEEN :startUtc AND :endUtc
        AND inv.status = 'Proforma'
        ${branchFilterSql}
      `,
      qOpts,
    ),
    sequelize.query(
      `
      SELECT
        ip.method AS method,
        COUNT(ip.id)::int AS tx_count,
        COALESCE(SUM(ip.amount), 0) AS collected_amount,
        COALESCE(SUM(ip.amount) FILTER (WHERE inv.created_at < :startUtc), 0) AS prior_balance_collected
      FROM "${schema}".invoice_payments ip
      INNER JOIN "${schema}".invoices inv ON inv.id = ip.invoice_id
      WHERE ip.created_at BETWEEN :startUtc AND :endUtc
        AND inv.status NOT IN ('Proforma', 'Void')
        ${branchFilterSql}
      GROUP BY ip.method
      `,
      qOpts,
    ),
    sequelize.query(
      `
      SELECT
        COUNT(*)::int AS outstanding_count,
        COALESCE(SUM(GREATEST(0, inv.total_amount - COALESCE(paid.paid_sum, 0))), 0) AS outstanding_created
      FROM "${schema}".invoices inv
      LEFT JOIN (
        SELECT invoice_id, SUM(amount) AS paid_sum
        FROM "${schema}".invoice_payments
        GROUP BY invoice_id
      ) paid ON paid.invoice_id = inv.id
      WHERE inv.created_at BETWEEN :startUtc AND :endUtc
        AND inv.status IN ('Unpaid', 'Partially Paid')
        ${branchFilterSql}
      `,
      qOpts,
    ),
    sequelize.query(
      `
      SELECT
        COUNT(r.id)::int AS refund_count,
        COALESCE(SUM(r.total_amount), 0) AS refund_total
      FROM "${schema}".refunds r
      WHERE r.created_at BETWEEN :startUtc AND :endUtc
        AND r.status = 'Completed'
        ${refundBranchFilterSql}
      `,
      qOpts,
    ),
    sequelize.query(
      `
      SELECT
        rp.method AS method,
        COUNT(rp.id)::int AS refund_tx_count,
        COALESCE(SUM(rp.amount), 0) AS refunded_amount
      FROM "${schema}".refund_payments rp
      INNER JOIN "${schema}".refunds r ON r.id = rp.refund_id
      WHERE r.created_at BETWEEN :startUtc AND :endUtc
        AND r.status = 'Completed'
        ${refundBranchFilterSql}
      GROUP BY rp.method
      `,
      qOpts,
    ),
    sequelize.query(
      `
      SELECT
        it.inventory_item_id,
        MAX(it.item_name) AS item_name,
        MAX(COALESCE(it.item_name_ar, ii.item_name_ar)) AS item_name_ar,
        MAX(COALESCE(it.fabric_type, ii.fabric_type)) AS fabric_type,
        MAX(COALESCE(it.color, ii.color)) AS color,
        MAX(COALESCE(it.barcode, ii.barcode)) AS barcode,
        COALESCE(SUM(COALESCE(it.meters, 0) * COALESCE(it.quantity, 1)), 0) AS meters_sold,
        COALESCE(SUM(COALESCE(it.quantity, 1)), 0)::int AS qty_sold,
        COUNT(it.id)::int AS line_count,
        COALESCE(SUM(it.total_price), 0) AS total_amount
      FROM "${schema}".invoice_items it
      INNER JOIN "${schema}".invoices inv ON inv.id = it.invoice_id
      LEFT JOIN "${schema}".inventory_items ii ON ii.id = it.inventory_item_id
      WHERE inv.created_at BETWEEN :startUtc AND :endUtc
        AND inv.status NOT IN ('Proforma', 'Void')
        ${branchFilterSql}
      GROUP BY it.inventory_item_id, it.item_name
      ORDER BY total_amount DESC, meters_sold DESC
      LIMIT 200
      `,
      qOpts,
    ),
    sequelize.query(
      `
      SELECT
        inv.created_by AS staff_id,
        COALESCE(u.full_name, 'Cashier') AS staff_name,
        COUNT(inv.id)::int AS invoice_count,
        COALESCE(SUM(inv.total_meters), 0) AS total_meters,
        COALESCE(SUM(inv.total_amount), 0) AS net_sales
      FROM "${schema}".invoices inv
      LEFT JOIN "${schema}".users u ON u.id = inv.created_by
      WHERE inv.created_at BETWEEN :startUtc AND :endUtc
        AND inv.status NOT IN ('Proforma', 'Void')
        ${branchFilterSql}
      GROUP BY inv.created_by, u.full_name
      ORDER BY net_sales DESC
      `,
      qOpts,
    ),
  ]);

  const collectedMap = new Map();
  let totalCollected = 0;
  let priorBalanceCollected = 0;
  for (const row of paymentRows) {
    const collected = round3(row.collected_amount);
    const prior = round3(row.prior_balance_collected);
    totalCollected = round3(totalCollected + collected);
    priorBalanceCollected = round3(priorBalanceCollected + prior);
    collectedMap.set(row.method, {
      collected,
      tx_count: Number(row.tx_count || 0),
    });
  }

  const refundMap = new Map();
  for (const row of refundMethodRows) {
    refundMap.set(row.method, {
      refunded: round3(row.refunded_amount),
      refund_tx_count: Number(row.refund_tx_count || 0),
    });
  }

  const allMethodNames = [
    ...KNOWN_METHODS,
    ...[...collectedMap.keys(), ...refundMap.keys()].filter(
      (m) => !KNOWN_METHODS.includes(m),
    ),
  ];

  const paymentMethods = [];
  for (const method of allMethodNames) {
    const c = collectedMap.get(method) || { collected: 0, tx_count: 0 };
    const r = refundMap.get(method) || { refunded: 0, refund_tx_count: 0 };
    if (c.collected > 0 || r.refunded > 0 || method === "Cash" || method === "K-Net") {
      paymentMethods.push({
        method,
        method_ar: toArabicPaymentMethod(method),
        collected: c.collected,
        refunded: r.refunded,
        net: round3(c.collected - r.refunded),
        tx_count: c.tx_count,
        refund_tx_count: r.refund_tx_count,
      });
    }
  }

  const totalRefunded = round3(refundSummaryRow.refund_total);
  const netCollected = round3(totalCollected - totalRefunded);
  const cashRow = paymentMethods.find((m) => m.method === "Cash");
  const expectedCash = cashRow ? cashRow.net : 0;

  const netSales = round3(salesRow.net_sales);
  const totalDiscount = round3(salesRow.total_discount);
  const grossSales = round3(netSales + totalDiscount);

  const itemsSold = itemRows.map((row) => ({
    inventory_item_id: row.inventory_item_id,
    item_name: row.item_name || "-",
    item_name_ar: resolveArabicInvoiceItemName(row),
    fabric_type: row.fabric_type || null,
    color: row.color || null,
    barcode: row.barcode || null,
    meters_sold: round3(row.meters_sold),
    qty_sold: Number(row.qty_sold || 0),
    line_count: Number(row.line_count || 0),
    total_amount: round3(row.total_amount),
  }));

  const staffBreakdown = staffRows.map((row) => ({
    staff_id: row.staff_id,
    staff_name: row.staff_name || "Cashier",
    invoice_count: Number(row.invoice_count || 0),
    total_meters: round3(row.total_meters),
    net_sales: round3(row.net_sales),
  }));

  return {
    store_name: tenant?.name || "Store",
    branch_id: targetBranchId,
    branch_name: targetBranchId
      ? branchRecord?.name || `Branch #${targetBranchId}`
      : "All Branches",
    timezone: KUWAIT_TIMEZONE,
    date: win.date,
    start_time: win.start_time,
    end_time: win.end_time,
    generated_at: new Date().toISOString(),
    generated_by: user?.full_name || user?.username || "Staff",
    totals: {
      invoices_count: Number(salesRow.invoices_count || 0),
      paid_count: Number(salesRow.paid_count || 0),
      partial_count: Number(salesRow.partial_count || 0),
      unpaid_count: Number(salesRow.unpaid_count || 0),
      refunded_invoice_count: Number(salesRow.refunded_invoice_count || 0),
      proforma_count: Number(proformaRow.proforma_count || 0),
      proforma_total: round3(proformaRow.proforma_total),
      gross_sales: grossSales,
      total_discount: totalDiscount,
      net_sales: netSales,
      total_meters: round3(salesRow.total_meters),
      total_collected: totalCollected,
      prior_balance_collected: priorBalanceCollected,
      refund_count: Number(refundSummaryRow.refund_count || 0),
      total_refunded: totalRefunded,
      net_collected: netCollected,
      outstanding_count: Number(outstandingRow.outstanding_count || 0),
      outstanding_created_today: round3(outstandingRow.outstanding_created),
    },
    payment_methods: paymentMethods,
    cash_reconciliation: buildCashReconciliation(expectedCash, counted_cash),
    items_sold: itemsSold,
    staff_breakdown: staffBreakdown,
    delivery_defaults: {
      owner_email: branchRecord?.email_invoice_to_store_address || "",
      owner_phone: branchRecord?.whatsapp_invoice_to_store_phone || "",
      email_configured: isEmailConfigured(),
      target_branch_id: branchRecord?.id || targetBranchId || null,
    },
  };
};

export const buildShiftSummaryEmailContent = (summary) => {
  const safeStore = escapeHtml(summary.store_name);
  const safeBranch = escapeHtml(summary.branch_name);
  const safeUser = escapeHtml(summary.generated_by);
  const windowStr = `${summary.date} (${summary.start_time} - ${summary.end_time} KWT)`;

  const subject = `[${summary.store_name}] ملخص نهاية الوردية ${summary.date} — ${formatKwd(summary.totals.net_sales)} د.ك`;

  const pmRows = (summary.payment_methods || [])
    .map(
      (pm) => `
      <tr>
        <td style="padding:8px;border-bottom:1px solid #e5e7eb;text-align:right;font-weight:600;">${escapeHtml(pm.method_ar)} (${escapeHtml(pm.method)})</td>
        <td style="padding:8px;border-bottom:1px solid #e5e7eb;text-align:center;direction:ltr;">${formatKwd(pm.collected)}</td>
        <td style="padding:8px;border-bottom:1px solid #e5e7eb;text-align:center;direction:ltr;color:#b91c1c;">${formatKwd(pm.refunded)}</td>
        <td style="padding:8px;border-bottom:1px solid #e5e7eb;text-align:left;direction:ltr;font-weight:700;">${formatKwd(pm.net)} KWD</td>
      </tr>
    `,
    )
    .join("");

  const itemRows = (summary.items_sold || [])
    .slice(0, 30)
    .map(
      (it, idx) => `
      <tr>
        <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:center;">${idx + 1}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:right;">${escapeHtml(it.item_name_ar || it.item_name)}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:center;direction:ltr;">${formatMeters(it.meters_sold)} m</td>
        <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:left;direction:ltr;font-weight:600;">${formatKwd(it.total_amount)} KWD</td>
      </tr>
    `,
    )
    .join("");

  const cashRecHtml = summary.cash_reconciliation
    ? `<div style="margin:16px 0;padding:12px 16px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;font-size:13px;">
        <strong>مطابقة الصندوق النقدي / Cash Reconciliation:</strong><br/>
        المتوقع / Expected: <strong dir="ltr">${formatKwd(summary.cash_reconciliation.expected_cash)} KWD</strong> &nbsp;|&nbsp;
        الفعلي / Counted: <strong dir="ltr">${formatKwd(summary.cash_reconciliation.counted_cash)} KWD</strong> &nbsp;|&nbsp;
        الفرق / Difference: <strong dir="ltr" style="color:${summary.cash_reconciliation.variance < -0.005 ? "#b91c1c" : "#15803d"};">${summary.cash_reconciliation.variance > 0 ? "+" : ""}${formatKwd(summary.cash_reconciliation.variance)} KWD</strong>
      </div>`
    : "";

  const html = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head><meta charset="utf-8" /></head>
<body style="margin:0;padding:24px;background:#f3f4f6;font-family:Tahoma,Arial,sans-serif;color:#111827;direction:rtl;">
  <div style="max-width:660px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e5e7eb;">
    <div style="background:#0f172a;color:#ffffff;padding:20px 24px;">
      <div style="font-size:20px;font-weight:700;">${safeStore} — ملخص نهاية الوردية</div>
      <div style="font-size:13px;color:#cbd5e1;margin-top:4px;">الفرع: ${safeBranch} • ${escapeHtml(windowStr)}</div>
    </div>
    <div style="padding:22px 24px;">
      <table style="width:100%;border-collapse:collapse;margin-bottom:16px;font-size:13px;">
        <tr>
          <td style="padding:10px;background:#f0fdfa;border:1px solid #ccfbf1;text-align:center;">
            <div style="color:#0f766e;">صافي المبيعات / Net Sales</div>
            <div style="font-size:17px;font-weight:700;direction:ltr;margin-top:4px;">${formatKwd(summary.totals.net_sales)} KWD</div>
          </td>
          <td style="padding:10px;background:#eff6ff;border:1px solid #dbeafe;text-align:center;">
            <div style="color:#1d4ed8;">صافي التحصيل / Net Collected</div>
            <div style="font-size:17px;font-weight:700;direction:ltr;margin-top:4px;">${formatKwd(summary.totals.net_collected)} KWD</div>
          </td>
          <td style="padding:10px;background:#fef2f2;border:1px solid #fee2e2;text-align:center;">
            <div style="color:#b91c1c;">المرتجعات / Refunds (${summary.totals.refund_count})</div>
            <div style="font-size:17px;font-weight:700;direction:ltr;margin-top:4px;">${formatKwd(summary.totals.total_refunded)} KWD</div>
          </td>
        </tr>
      </table>
      <div style="font-size:13px;color:#475569;margin-bottom:14px;">
        الفواتير: <strong>${summary.totals.invoices_count}</strong> &nbsp;|&nbsp;
        الأمتار المباعة: <strong dir="ltr">${formatMeters(summary.totals.total_meters)} m</strong> &nbsp;|&nbsp;
        الخصومات: <strong dir="ltr">${formatKwd(summary.totals.total_discount)} KWD</strong> &nbsp;|&nbsp;
        آجل اليوم: <strong dir="ltr">${formatKwd(summary.totals.outstanding_created_today)} KWD</strong>
      </div>
      ${cashRecHtml}
      <h3 style="margin:16px 0 8px;font-size:15px;">تفصيل طرق الدفع / Payment Methods</h3>
      <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:18px;">
        <thead>
          <tr style="background:#f1f5f9;">
            <th style="padding:8px;text-align:right;">الطريقة</th>
            <th style="padding:8px;text-align:center;">المحصل</th>
            <th style="padding:8px;text-align:center;">المرتجع</th>
            <th style="padding:8px;text-align:left;">الصافي</th>
          </tr>
        </thead>
        <tbody>${pmRows}</tbody>
      </table>
      ${
        itemRows
          ? `<h3 style="margin:16px 0 8px;font-size:15px;">الأصناف المباعة / Items Sold (${summary.items_sold.length})</h3>
             <table style="width:100%;border-collapse:collapse;font-size:12.5px;">
               <thead>
                 <tr style="background:#f1f5f9;">
                   <th style="padding:6px 8px;text-align:center;">#</th>
                   <th style="padding:6px 8px;text-align:right;">الصنف</th>
                   <th style="padding:6px 8px;text-align:center;">الأمتار</th>
                   <th style="padding:6px 8px;text-align:left;">الإجمالي</th>
                 </tr>
               </thead>
               <tbody>${itemRows}</tbody>
             </table>`
          : ""
      }
      <p style="margin-top:18px;font-size:12px;color:#64748b;">
        أُعد بواسطة: ${safeUser} • مرفق ملف PDF الكامل لتقرير نهاية الوردية.
      </p>
    </div>
  </div>
</body>
</html>`;

  const text = buildShiftSummaryTextMessage(summary);
  return { subject, html, text };
};

export const buildShiftSummaryTextMessage = (summary) => {
  const lines = [
    `📊 *ملخص نهاية الوردية — ${summary.store_name}*`,
    `🏬 الفرع: ${summary.branch_name}`,
    `📅 التاريخ: ${summary.date} (${summary.start_time} - ${summary.end_time})`,
    `━━━━━━━━━━━━━━`,
    `🧾 الفواتير: ${summary.totals.invoices_count} | الأمتار: ${formatMeters(summary.totals.total_meters)} م`,
    `💰 صافي المبيعات: ${formatKwd(summary.totals.net_sales)} د.ك`,
    `✅ صافي التحصيل: ${formatKwd(summary.totals.net_collected)} د.ك`,
    `↩️ المرتجعات (${summary.totals.refund_count}): ${formatKwd(summary.totals.total_refunded)} د.ك`,
  ];

  if (summary.totals.outstanding_created_today > 0.001) {
    lines.push(`⏳ آجل / متبقي اليوم: ${formatKwd(summary.totals.outstanding_created_today)} د.ك`);
  }

  lines.push(`━━━━━━━━━━━━━━`, `💳 *طرق الدفع (الصافي):*`);
  for (const pm of summary.payment_methods || []) {
    lines.push(`• ${pm.method_ar} (${pm.method}): ${formatKwd(pm.net)} د.ك`);
  }

  if (summary.cash_reconciliation) {
    const rec = summary.cash_reconciliation;
    const sign = rec.variance > 0 ? "+" : "";
    lines.push(
      `━━━━━━━━━━━━━━`,
      `💵 *مطابقة الصندوق النقدي:*`,
      `المتوقع: ${formatKwd(rec.expected_cash)} | الفعلي: ${formatKwd(rec.counted_cash)} | الفرق: ${sign}${formatKwd(rec.variance)} د.ك`,
    );
  }

  if ((summary.items_sold || []).length > 0) {
    lines.push(`━━━━━━━━━━━━━━`, `🧵 *أبرز الأصناف المباعة (${summary.items_sold.length}):*`);
    for (const it of summary.items_sold.slice(0, 10)) {
      lines.push(
        `• ${it.item_name_ar || it.item_name}: ${formatMeters(it.meters_sold)} م — ${formatKwd(it.total_amount)} د.ك`,
      );
    }
  }

  lines.push(`👤 أُعد بواسطة: ${summary.generated_by}`);
  return lines.join("\n");
};

export const getShiftSummary = async (req, res) => {
  try {
    const summary = await computeShiftSummaryData({
      schema: req.tenant.db_schema,
      tenant: req.tenant,
      user: req.user,
      date: req.query.date,
      start_time: req.query.start_time,
      end_time: req.query.end_time,
      branch_id: req.query.branch_id,
      counted_cash: req.query.counted_cash,
    });

    return res.json({ success: true, data: summary });
  } catch (error) {
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    logger.error("Shift summary error", {
      component: "sales",
      error: error?.message,
      stack: error?.stack,
    });
    return res
      .status(500)
      .json({ message: "Failed to generate shift summary." });
  }
};

export const getShiftSummaryPDF = async (req, res) => {
  try {
    const summary = await computeShiftSummaryData({
      schema: req.tenant.db_schema,
      tenant: req.tenant,
      user: req.user,
      date: req.query.date,
      start_time: req.query.start_time,
      end_time: req.query.end_time,
      branch_id: req.query.branch_id,
      counted_cash: req.query.counted_cash,
    });

    const pdfBuffer = await generateShiftSummaryPDF(summary);
    const fileName = `shift-summary-${summary.date}.pdf`;
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `${req.query.disposition === "inline" ? "inline" : "attachment"}; filename="${fileName}"`,
    );
    return res.send(pdfBuffer);
  } catch (error) {
    logger.error("Shift summary PDF error", {
      component: "sales",
      error: error?.message,
      stack: error?.stack,
    });
    return res
      .status(500)
      .json({ message: "Failed to generate shift summary PDF." });
  }
};

export const sendShiftSummaryEmail = async (req, res) => {
  try {
    const summary = await computeShiftSummaryData({
      schema: req.tenant.db_schema,
      tenant: req.tenant,
      user: req.user,
      date: req.body.date,
      start_time: req.body.start_time,
      end_time: req.body.end_time,
      branch_id: req.body.branch_id,
      counted_cash: req.body.counted_cash,
    });

    const targetEmail =
      normalizeEmail(req.body.email) ||
      normalizeEmail(summary.delivery_defaults.owner_email);
    if (!isValidEmail(targetEmail)) {
      return res
        .status(400)
        .json({ message: "A valid recipient email address is required." });
    }

    if (!isEmailConfigured()) {
      return res.status(503).json({
        code: "EMAIL_NOT_CONFIGURED",
        message:
          "Email service is not configured on the server yet. Please configure BREVO_API_KEY, RESEND_API_KEY, or SMTP settings.",
      });
    }

    const pdfBuffer = await generateShiftSummaryPDF(summary);
    const content = buildShiftSummaryEmailContent(summary);

    const result = await sendEmail({
      to: targetEmail,
      subject: content.subject,
      html: content.html,
      text: content.text,
      fromName: req.tenant.name || "Qummash POS",
      attachments: [
        {
          filename: `shift-summary-${summary.date}.pdf`,
          content: pdfBuffer,
          contentType: "application/pdf",
        },
      ],
    });

    return res.json({
      success: true,
      message: "Shift summary sent via email successfully.",
      data: { to: targetEmail, provider: result.provider },
    });
  } catch (error) {
    if (error?.statusCode) {
      return res
        .status(error.statusCode)
        .json({ code: error.code || undefined, message: error.message });
    }
    logger.error("Send shift summary email error", {
      component: "sales",
      error: error?.message,
      stack: error?.stack,
    });
    return res
      .status(500)
      .json({ message: "Failed to send shift summary email." });
  }
};

export const sendShiftSummaryWhatsApp = async (req, res) => {
  try {
    const summary = await computeShiftSummaryData({
      schema: req.tenant.db_schema,
      tenant: req.tenant,
      user: req.user,
      date: req.body.date,
      start_time: req.body.start_time,
      end_time: req.body.end_time,
      branch_id: req.body.branch_id,
      counted_cash: req.body.counted_cash,
    });

    const targetPhone = String(
      req.body.phone || summary.delivery_defaults.owner_phone || "",
    ).trim();
    if (!targetPhone || targetPhone.length < 8) {
      return res
        .status(400)
        .json({ message: "A valid WhatsApp phone number is required." });
    }

    const pdfBuffer = await generateShiftSummaryPDF(summary);
    const fileName = `shift-summary-${summary.date}.pdf`;
    const caption = buildShiftSummaryTextMessage(summary);
    const waBranchId = summary.delivery_defaults.target_branch_id || req.user.branch_id || null;

    if (isRedisEnabled()) {
      const jobId = await enqueueTransactionalDocument({
        tenantSlug: req.tenant.slug,
        phone: targetPhone,
        pdfBuffer,
        fileName,
        caption,
        branchId: waBranchId,
        invoiceNumber: `SHIFT-${summary.date}`,
      });
      return res.status(202).json({
        success: true,
        queued: true,
        jobId,
        message: "Shift summary queued for WhatsApp delivery.",
      });
    }

    const { sendWhatsAppDocument } = await import(
      "../../utils/whatsapp.service.js"
    );
    const ok = await sendWhatsAppDocument(
      req.tenant.slug,
      targetPhone,
      pdfBuffer,
      fileName,
      caption,
      waBranchId,
    );

    if (ok) {
      return res.json({
        success: true,
        message: "Shift summary sent via WhatsApp successfully.",
      });
    }

    return res.status(500).json({
      message:
        "Failed to send shift summary via WhatsApp. Please check WhatsApp connection.",
    });
  } catch (error) {
    logger.error("Send shift summary WhatsApp error", {
      component: "sales",
      error: error?.message,
      stack: error?.stack,
    });
    return res
      .status(500)
      .json({ message: "Failed to send shift summary via WhatsApp." });
  }
};
