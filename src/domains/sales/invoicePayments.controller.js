import crypto from "crypto";
import { Op } from "sequelize";
import sequelize from "../../config/database.js";
import Invoice from "./invoice.model.js";
import InvoiceItem from "./invoice-item.model.js";
import InvoicePayment from "./payment.model.js";
import InventoryItem from "../inventory/item.model.js";
import Customer from "../customers/customer.model.js";
import User from "../auth/user.model.js";
import { applySaleToStock } from "../../utils/stock.js";
import { canBranchAccessItem } from "../inventory/inventorySharing.helper.js";
import { invalidateDashboardCache } from "../../utils/dashboard-cache.js";
import logger from "../../utils/logger.js";
import { dispatchAutoInvoiceEmails } from "./salesEmail.controller.js";
import { toFils, fromFils, roundKwd, sumToFils } from "../../utils/filsMath.js";

const FILS_TOLERANCE = 1; // 1 fils = 0.001 KWD
const SCHEMA_RE = /^[a-zA-Z0-9_]+$/;

export const computeInvoicePaymentTotals = (invoice, payments = []) => {
  const totalFils = toFils(invoice?.total_amount ?? 0);
  const status = invoice?.status || "Paid";
  const paidFils = sumToFils((payments || []).map((p) => p?.amount));
  const nonCollectible = ["Proforma", "Void", "Refunded"].includes(status);
  const balanceFils = nonCollectible ? 0 : Math.max(0, totalFils - paidFils);

  return { paid_amount: fromFils(paidFils), balance_due: fromFils(balanceFils) };
};

export const enrichInvoiceWithPaymentSummary = (invoice) => {
  const plain = typeof invoice?.toJSON === "function" ? invoice.toJSON() : { ...invoice };
  const payments = Array.isArray(plain.payments) ? plain.payments : [];
  const { paid_amount, balance_due } = computeInvoicePaymentTotals(plain, payments);
  return {
    ...plain,
    paid_amount,
    balance_due,
  };
};

const canAccessInvoice = (user, invoice) =>
  user.role === "store_owner" ||
  Number(invoice.branch_id) === Number(user.branch_id);

/**
 * POST /api/sales/invoices/:id/payments
 * Records a new partial or full settlement payment on an Unpaid / Partially Paid invoice
 * and automatically updates invoice.status -> Partially Paid or Paid.
 */
export const recordInvoicePayment = async (req, res) => {
  try {
    const schema = req.tenant.db_schema;
    const invoiceId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
      return res.status(400).json({ message: "Invalid invoice ID." });
    }

    const { method, amount, reference_number, notes } = req.body;
    const paymentAmountFils = toFils(amount);
    const paymentAmount = fromFils(paymentAmountFils);
    if (paymentAmountFils <= 0) {
      return res.status(400).json({ message: "Payment amount must be greater than zero." });
    }

    const updatedInvoice = await sequelize.transaction(async (transaction) => {
      const invoice = await Invoice.schema(schema).findByPk(invoiceId, {
        lock: transaction.LOCK.UPDATE,
        transaction,
      });

      if (!invoice) {
        const err = new Error("Invoice not found.");
        err.statusCode = 404;
        throw err;
      }

      if (!canAccessInvoice(req.user, invoice)) {
        const err = new Error("Access denied to this invoice.");
        err.statusCode = 403;
        throw err;
      }

      if (!["Unpaid", "Partially Paid"].includes(invoice.status)) {
        const err = new Error(
          `Payments can only be recorded on Unpaid or Partially Paid invoices (current status: ${invoice.status}).`,
        );
        err.statusCode = 400;
        throw err;
      }

      const existingPayments = await InvoicePayment.schema(schema).findAll({
        where: { invoice_id: invoice.id },
        transaction,
      });

      const paidSoFarFils = sumToFils(existingPayments.map((p) => p.amount));
      const totalAmountFils = toFils(invoice.total_amount);
      const remainingFils = Math.max(0, totalAmountFils - paidSoFarFils);
      const remaining = fromFils(remainingFils);

      if (paymentAmountFils > remainingFils + FILS_TOLERANCE) {
        const err = new Error(
          `Payment (${paymentAmount.toFixed(3)} KWD) exceeds remaining balance (${remaining.toFixed(3)} KWD).`,
        );
        err.statusCode = 400;
        throw err;
      }

      const appliedFils = Math.min(paymentAmountFils, remainingFils);
      const appliedAmount = fromFils(appliedFils);

      if (appliedFils > 0) {
        await InvoicePayment.schema(schema).create(
          {
            invoice_id: invoice.id,
            method,
            amount: appliedAmount,
            reference_number: reference_number || null,
          },
          { transaction },
        );
      }

      const newPaidFils = paidSoFarFils + appliedFils;
      const newBalanceFils = Math.max(0, totalAmountFils - newPaidFils);
      const nextStatus = newBalanceFils <= FILS_TOLERANCE ? "Paid" : "Partially Paid";

      const updateFields = { status: nextStatus };
      if (notes && String(notes).trim()) {
        const noteLine = `[Payment ${appliedAmount.toFixed(3)} KWD - ${method}] ${String(notes).trim()}`;
        updateFields.notes = invoice.notes ? `${invoice.notes}\n${noteLine}` : noteLine;
      }

      await invoice.update(updateFields, { transaction });

      const reloaded = await Invoice.schema(schema).findByPk(invoice.id, {
        include: [
          { model: InvoiceItem.schema(schema), as: "items" },
          { model: InvoicePayment.schema(schema), as: "payments" },
          { model: Customer.schema(schema), as: "customer", attributes: ["id", "full_name", "phone", "email"] },
          { model: User.schema(schema), as: "creator", attributes: ["id", "full_name"] },
        ],
        transaction,
      });

      return enrichInvoiceWithPaymentSummary(reloaded);
    });

    await invalidateDashboardCache(req.tenant.slug);

    res.json({
      success: true,
      message:
        updatedInvoice.status === "Paid"
          ? "Payment recorded and invoice marked as Paid."
          : "Partial payment recorded successfully.",
      data: updatedInvoice,
    });
  } catch (error) {
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    logger.error("Record Invoice Payment Error", {
      component: "sales",
      error: error?.message,
      stack: error?.stack,
    });
    res.status(500).json({ message: "Failed to record payment." });
  }
};

/**
 * POST /api/sales/invoices/:id/convert-proforma
 * Atomically converts a Proforma quote into a real Invoice:
 * locks & deducts inventory stock (FOR UPDATE), records optional payment(s),
 * assigns a real INV- number, and transitions status to Paid / Partially Paid / Unpaid.
 */
export const convertProformaToInvoice = async (req, res) => {
  try {
    const schema = req.tenant.db_schema;
    if (!SCHEMA_RE.test(schema)) {
      return res.status(400).json({ message: "Invalid tenant schema." });
    }
    const invoiceId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
      return res.status(400).json({ message: "Invalid invoice ID." });
    }

    const { payment_mode = "paid", payments: rawPayments = [], notes } = req.body;
    const payments = (Array.isArray(rawPayments) ? rawPayments : [])
      .map((p) => ({
        ...p,
        amount: roundKwd(p.amount),
      }))
      .filter((p) => toFils(p.amount) > 0);

    const convertedInvoice = await sequelize.transaction(async (transaction) => {
      const invoice = await Invoice.schema(schema).findByPk(invoiceId, {
        lock: transaction.LOCK.UPDATE,
        transaction,
      });

      if (!invoice) {
        const err = new Error("Invoice not found.");
        err.statusCode = 404;
        throw err;
      }

      if (!canAccessInvoice(req.user, invoice)) {
        const err = new Error("Access denied to this invoice.");
        err.statusCode = 403;
        throw err;
      }

      if (invoice.status !== "Proforma") {
        const err = new Error(
          `Only Proforma quotes can be converted (current status: ${invoice.status}).`,
        );
        err.statusCode = 400;
        throw err;
      }

      const invoiceItems = await InvoiceItem.schema(schema).findAll({
        where: { invoice_id: invoice.id },
        order: [["inventory_item_id", "ASC"]],
        transaction,
      });

      if (invoiceItems.length === 0) {
        const err = new Error("Proforma invoice has no items.");
        err.statusCode = 400;
        throw err;
      }

      const uniqueInvIds = [
        ...new Set(invoiceItems.map((it) => Number(it.inventory_item_id))),
      ].sort((a, b) => a - b);

      const lockedItems = await InventoryItem.schema(schema).findAll({
        where: { id: { [Op.in]: uniqueInvIds } },
        order: [["id", "ASC"]],
        lock: transaction.LOCK.UPDATE,
        transaction,
      });
      const lockedMap = new Map(lockedItems.map((it) => [Number(it.id), it]));

      for (const line of invoiceItems) {
        const invItem = lockedMap.get(Number(line.inventory_item_id));
        if (!invItem) {
          const err = new Error(
            `Inventory item "${line.item_name || line.inventory_item_id}" no longer exists.`,
          );
          err.statusCode = 400;
          throw err;
        }

        const hasAccess = await canBranchAccessItem(
          schema,
          invItem,
          invoice.branch_id,
          transaction,
        );
        if (!hasAccess) {
          const err = new Error(
            `Branch no longer has access to item "${invItem.item_name || invItem.id}".`,
          );
          err.statusCode = 403;
          throw err;
        }

        const deduction = applySaleToStock(
          invItem,
          parseFloat(line.meters) || 0,
          Math.max(1, parseInt(line.quantity, 10) || 1),
        );
        if (!deduction.ok) {
          const err = new Error(
            `Insufficient stock for "${invItem.item_name || invItem.id}". Available: ${deduction.availableMeters.toFixed(3)} m, requested: ${deduction.soldMeters.toFixed(3)} m.`,
          );
          err.statusCode = 400;
          throw err;
        }

        await invItem.update(
          {
            quantity: deduction.quantity,
            length_m: deduction.length_m,
            status: deduction.status,
          },
          { transaction },
        );

        // Refresh cost_per_meter_snapshot at conversion time (when stock is actually deducted)
        // so COGS matches Inventory Reduction under IAS 2 / IFRS 15.
        const currentCost = roundKwd(invItem.cost_per_meter || 0);
        if (toFils(line.cost_per_meter_snapshot) !== toFils(currentCost)) {
          await line.update(
            { cost_per_meter_snapshot: currentCost },
            { transaction },
          );
        }
      }

      const grandTotalFils = toFils(invoice.total_amount);
      const grandTotal = fromFils(grandTotalFils);
      const totalPaidFils = sumToFils(payments.map((p) => p.amount));
      const totalPaid = fromFils(totalPaidFils);
      const paymentDiffFils = Math.abs(totalPaidFils - grandTotalFils);

      let nextStatus = "Paid";
      if (payment_mode === "paid") {
        if (paymentDiffFils > FILS_TOLERANCE) {
          const err = new Error(
            `Payment mismatch. Total paid: ${totalPaid.toFixed(3)} KWD, Grand total: ${grandTotal.toFixed(3)} KWD.`,
          );
          err.statusCode = 400;
          throw err;
        }
        nextStatus = "Paid";
      } else {
        if (totalPaidFils > grandTotalFils + FILS_TOLERANCE) {
          const err = new Error(
            `Paid amount (${totalPaid.toFixed(3)} KWD) cannot exceed invoice total (${grandTotal.toFixed(3)} KWD).`,
          );
          err.statusCode = 400;
          throw err;
        }
        if (totalPaidFils <= 0) {
          nextStatus = "Unpaid";
        } else if (paymentDiffFils <= FILS_TOLERANCE) {
          nextStatus = "Paid";
        } else {
          nextStatus = "Partially Paid";
        }
      }

      const conversionTime = new Date();

      if (payments.length > 0) {
        await InvoicePayment.schema(schema).bulkCreate(
          payments.map((p) => ({
            invoice_id: invoice.id,
            method: p.method,
            amount: roundKwd(p.amount),
            reference_number: p.reference_number || null,
            createdAt: conversionTime,
          })),
          { transaction },
        );
      }

      // Generate a real INV- number when converting PRF- -> INV-
      let finalInvoiceNumber = invoice.invoice_number;
      if (String(finalInvoiceNumber || "").toUpperCase().startsWith("PRF-")) {
        const results = await sequelize.query(
          `UPDATE "${schema}".branches SET next_invoice_sequence = next_invoice_sequence + 1 WHERE id = :branchId RETURNING next_invoice_sequence`,
          {
            replacements: { branchId: invoice.branch_id },
            transaction,
          },
        );
        const seqRaw = results[0]?.[0]?.next_invoice_sequence;
        finalInvoiceNumber = seqRaw
          ? `INV-${invoice.branch_id}-${seqRaw - 1}`
          : `INV-${Date.now()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
      }

      await invoice.update(
        {
          invoice_number: finalInvoiceNumber,
          status: nextStatus,
          converted_at: conversionTime,
          pdf_path: null,
          ...(notes !== undefined ? { notes } : {}),
        },
        { transaction },
      );

      // Update created_at to conversion date so revenue recognition aligns with IFRS 15
      // and matches InvoicePayment.createdAt
      await sequelize.query(
        `UPDATE "${schema}".invoices
         SET created_at = :conversionTime, converted_at = :conversionTime, pdf_path = NULL, updated_at = NOW()
         WHERE id = :invoiceId`,
        {
          replacements: { conversionTime, invoiceId: invoice.id },
          transaction,
        },
      );

      const reloaded = await Invoice.schema(schema).findByPk(invoice.id, {
        include: [
          { model: InvoiceItem.schema(schema), as: "items" },
          { model: InvoicePayment.schema(schema), as: "payments" },
          { model: Customer.schema(schema), as: "customer", attributes: ["id", "full_name", "phone", "email"] },
          { model: User.schema(schema), as: "creator", attributes: ["id", "full_name"] },
        ],
        transaction,
      });

      return enrichInvoiceWithPaymentSummary(reloaded);
    });

    await invalidateDashboardCache(req.tenant.slug);

    void dispatchAutoInvoiceEmails({
      schema,
      invoiceId: convertedInvoice.id,
      tenant: req.tenant,
    }).catch((emailErr) => {
      logger.error("Error auto-emailing converted proforma invoice", {
        component: "sales",
        invoiceId: convertedInvoice.id,
        error: emailErr?.message,
      });
    });

    res.json({
      success: true,
      message: "Proforma quote converted into final invoice successfully.",
      data: convertedInvoice,
    });
  } catch (error) {
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    logger.error("Convert Proforma Error", {
      component: "sales",
      error: error?.message,
      stack: error?.stack,
    });
    res.status(500).json({ message: "Failed to convert proforma invoice." });
  }
};

/**
 * POST /api/sales/invoices/:id/void
 * Voids a Proforma quote (no inventory was deducted).
 */
export const voidProformaInvoice = async (req, res) => {
  try {
    const schema = req.tenant.db_schema;
    const invoiceId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
      return res.status(400).json({ message: "Invalid invoice ID." });
    }

    const invoice = await Invoice.schema(schema).findByPk(invoiceId);
    if (!invoice) {
      return res.status(404).json({ message: "Invoice not found." });
    }
    if (!canAccessInvoice(req.user, invoice)) {
      return res.status(403).json({ message: "Access denied to this invoice." });
    }
    if (invoice.status !== "Proforma") {
      return res.status(400).json({
        message: "Only Proforma quotes can be voided directly. Use Refund for finalized invoices.",
      });
    }

    await invoice.update({ status: "Void" });
    await invalidateDashboardCache(req.tenant.slug);

    res.json({
      success: true,
      message: "Proforma quote cancelled.",
      data: enrichInvoiceWithPaymentSummary(invoice),
    });
  } catch (error) {
    logger.error("Void Proforma Error", {
      component: "sales",
      error: error?.message,
    });
    res.status(500).json({ message: "Failed to cancel proforma quote." });
  }
};
