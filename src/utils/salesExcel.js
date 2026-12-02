import ExcelJS from "exceljs";
import { toArabicPaymentMethod } from "./arabicInvoiceLocalization.js";

// The report is handed to Kuwaiti customers, so its headers are always Arabic.
// A fabric shop sells by the metre, hence metres instead of the gold-shop grams.
const SALES_EXCEL_HEADERS = [
  "التاريخ",
  "الوقت",
  "رقم الفاتورة",
  "الحالة",
  "الفرع",
  "البائع",
  "اسم العميل",
  "الهاتف",
  "العنوان",
  "إجمالي الأمتار (متر)",
  "المبلغ الإجمالي (د.ك)",
  "المدفوع (د.ك)",
  "المتبقي (د.ك)",
  "طريقة الدفع",
];

const STATUS_AR = {
  Paid: "مدفوعة",
  "Partially Paid": "مدفوعة جزئياً",
  Unpaid: "غير مدفوعة (آجل)",
  Proforma: "فاتورة مبدئية",
  Void: "ملغاة",
  Refunded: "مسترجعة",
  "Partially Refunded": "مسترجعة جزئياً",
};

const SALES_EXCEL_SHEET_NAME = "المبيعات";

const SALES_EXCEL_KEYS = [
  { key: "date", width: 15 },
  { key: "time", width: 10 },
  { key: "inv", width: 25 },
  { key: "status", width: 18 },
  { key: "branch", width: 15 },
  { key: "seller", width: 20 },
  { key: "cust_name", width: 25 },
  { key: "phone", width: 15 },
  { key: "address", width: 25 },
  { key: "meters", width: 18 },
  { key: "amount", width: 18 },
  { key: "paid", width: 16 },
  { key: "balance", width: 16 },
  { key: "payment", width: 28 },
];

const buildSalesExcelColumns = () =>
  SALES_EXCEL_KEYS.map((col, i) => ({
    header: SALES_EXCEL_HEADERS[i],
    key: col.key,
    width: col.width,
  }));

const buildSalesExcelRow = (inv) => {
  const invDate = new Date(inv.createdAt);
  const pays = Array.isArray(inv.payments) ? inv.payments : [];
  const totalAmount = parseFloat(inv.total_amount || 0) || 0;
  const paidAmount = pays.reduce((s, p) => s + (parseFloat(p.amount) || 0), 0);
  const status = inv.status || "Paid";
  const nonCollectible = ["Proforma", "Void", "Refunded"].includes(status);
  const balanceDue = nonCollectible ? 0 : Math.max(0, totalAmount - paidAmount);
  const paymentStr = pays.length
    ? pays
        .map(
          (p) =>
            `${toArabicPaymentMethod(p.method)}: ${parseFloat(p.amount).toFixed(3)}`,
        )
        .join(" | ")
    : status === "Unpaid"
      ? "آجل (غير مدفوع)"
      : "-";

  return {
    date: invDate.toLocaleDateString(),
    time: invDate.toLocaleTimeString(),
    inv: inv.invoice_number,
    status: STATUS_AR[status] || status,
    branch: (inv.branch && inv.branch.name) || "Main",
    seller: (inv.creator && inv.creator.full_name) || "Admin",
    cust_name: (inv.customer && inv.customer.full_name) || "-",
    phone: (inv.customer && inv.customer.phone) || "-",
    address: (inv.customer && inv.customer.address) || "-",
    meters: (parseFloat(inv.total_meters) || 0).toFixed(3),
    amount: totalAmount.toFixed(3),
    paid: paidAmount.toFixed(3),
    balance: balanceDue.toFixed(3),
    payment: paymentStr,
  };
};

/**
 * Writes the sales report straight into the HTTP response in pages.
 * Rows are committed to a streaming workbook writer, so memory stays flat
 * instead of holding thousands of invoices plus a full xlsx buffer.
 */
export const streamSalesExcel = async ({
  res,
  filename,
  fetchPage,
  totalCount,
  pageSize = 1000,
}) => {
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${filename}.xlsx"`,
  );

  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
    stream: res,
    useStyles: false,
    useSharedStrings: false,
  });
  const worksheet = workbook.addWorksheet(SALES_EXCEL_SHEET_NAME);
  worksheet.columns = buildSalesExcelColumns();

  let written = 0;
  for (let offset = 0; offset < totalCount; offset += pageSize) {
    const invoices = await fetchPage(pageSize, offset);
    if (!invoices || invoices.length === 0) break;

    for (const inv of invoices) {
      worksheet.addRow(buildSalesExcelRow(inv)).commit();
      written += 1;
    }
  }

  worksheet.commit();
  await workbook.commit();
  return written;
};

export const generateSalesExcelBuffer = async (invoices) => {
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet(SALES_EXCEL_SHEET_NAME);
  worksheet.columns = buildSalesExcelColumns();
  for (const inv of invoices) {
    worksheet.addRow(buildSalesExcelRow(inv));
  }
  return await workbook.xlsx.writeBuffer();
};
