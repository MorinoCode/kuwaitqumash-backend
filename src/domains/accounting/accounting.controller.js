import logger from "../../utils/logger.js";
import {
  getFinancialStatements,
  resolveAccountingPeriod,
} from "./financialReports.service.js";
import { generateQaydAuditWorkbookBuffer } from "./qaydExcel.exporter.js";

const parseStatementQuery = (query = {}) => {
  const startDate = query.startDate ?? query.start_date;
  const endDate = query.endDate ?? query.end_date;
  const branchId = query.branchId ?? query.branch_id;

  const period = resolveAccountingPeriod(startDate, endDate);
  return {
    startDate: period.startYmd,
    endDate: period.endYmd,
    branchId,
  };
};

const handleAccountingError = (res, req, error, contextLabel) => {
  if (error?.statusCode) {
    return res.status(error.statusCode).json({ message: error.message });
  }
  logger.error(contextLabel, {
    component: "accounting",
    error: error?.message,
    stack: error?.stack,
    requestId: req?.requestId,
  });
  return res.status(500).json({
    message: "Failed to generate accounting financial statements.",
  });
};

/**
 * GET /api/accounting/statements
 * Returns IFRS / Kuwait MOCI Qayd financial statements, 15-account double-entry
 * Trial Balance, Income Statement, As-Of Balance Sheet, and Audit Checks.
 */
export const getStatements = async (req, res) => {
  try {
    const { startDate, endDate, branchId } = parseStatementQuery(req.query);
    const statements = await getFinancialStatements({
      schema: req.tenant?.db_schema,
      tenant: req.tenant,
      user: req.user,
      startDate,
      endDate,
      branchId,
    });

    return res.json({
      success: true,
      data: statements,
    });
  } catch (error) {
    return handleAccountingError(
      res,
      req,
      error,
      "Get Financial Statements Error",
    );
  }
};

/**
 * GET /api/accounting/export/qayd-excel
 * Streams an Arabic RTL 6-sheet ExcelJS Qayd / IFRS XBRL audit workbook.
 */
export const exportQaydExcel = async (req, res) => {
  try {
    const { startDate, endDate, branchId } = parseStatementQuery(req.query);
    const statements = await getFinancialStatements({
      schema: req.tenant?.db_schema,
      tenant: req.tenant,
      user: req.user,
      startDate,
      endDate,
      branchId,
    });

    const buffer = await generateQaydAuditWorkbookBuffer(statements);
    const start = statements.meta.start_date;
    const end = statements.meta.end_date;
    const filename = `qummash-qayd-xbrl-${start}_${end}.xlsx`;

    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Cache-Control", "no-store");

    return res.send(Buffer.from(buffer));
  } catch (error) {
    return handleAccountingError(res, req, error, "Export Qayd Excel Error");
  }
};
