import { Op } from "sequelize";
import sequelize from "../../config/database.js";
import Invoice from "./invoice.model.js";
import InvoiceItem from "./invoice-item.model.js";
import InvoicePayment from "./payment.model.js";
import Refund from "./refund.model.js";
import InventoryItem from "../inventory/item.model.js";
import Customer from "../customers/customer.model.js";
import User from "../auth/user.model.js";
import Branch from "../store/branch.model.js";
import logger from "../../utils/logger.js";
import { applyRefundToStock, applySaleToStock } from "../../utils/stock.js";
import { buildAutoArabicItemName } from "../../utils/arabicInvoiceLocalization.js";
import { canBranchAccessItem } from "../inventory/inventorySharing.helper.js";
import { invalidateDashboardCache } from "../../utils/dashboard-cache.js";
import { enrichInvoiceWithPaymentSummary } from "./invoicePayments.controller.js";
import { getTodayKuwaitYmd } from "./shiftSummary.controller.js";

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SCHEMA_RE = /^[a-zA-Z0-9_]+$/;
const SALESMAN_MAX_BACKDATE_DAYS = 30;
const MAX_EDIT_HISTORY = 30;

const round3 = (v) => Math.round((Number(v) || 0) * 1000) / 1000;

const toKuwaitYmdFromDate = (d) => {
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return null;
  return getTodayKuwaitYmd(dt);
};

/**
 * Validates and resolves an optional YYYY-MM-DD Kuwait local sale_date.
 * - Future dates are ALWAYS rejected.
 * - store_owner & branch_manager may pick any past date.
 * - sales_man may backdate up to 30 days.
 */
export const resolveValidatedSaleDate = (
  rawSaleDate,
  userRole = "sales_man",
  now = new Date(),
) => {
  const todayYmd = getTodayKuwaitYmd(now);
  if (rawSaleDate === undefined || rawSaleDate === null || String(rawSaleDate).trim() === "") {
    return {
      effectiveDate: now,
      isBackdated: false,
      saleDateYmd: todayYmd,
    };
  }

  const trimmed = String(rawSaleDate).trim();
  const match = DATE_RE.exec(trimmed);
  if (!match) {
    const err = new Error("Invalid sale date format. Expected YYYY-MM-DD.");
    err.statusCode = 400;
    throw err;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() + 1 !== month ||
    probe.getUTCDate() !== day
  ) {
    const err = new Error("Invalid calendar date.");
    err.statusCode = 400;
    throw err;
  }

  const [ty, tm, td] = todayYmd.split("-").map(Number);
  const todayMidUtc = Date.UTC(ty, tm - 1, td, 12, 0, 0);
  const chosenMidUtc = Date.UTC(year, month - 1, day, 12, 0, 0);
  const diffDays = Math.round((todayMidUtc - chosenMidUtc) / (24 * 60 * 60 * 1000));

  if (diffDays < 0) {
    const err = new Error("Future invoice dates are not allowed.");
    err.statusCode = 400;
    throw err;
  }

  if (
    userRole === "sales_man" &&
    diffDays > SALESMAN_MAX_BACKDATE_DAYS
  ) {
    const err = new Error(
      `Sales staff can only backdate invoices up to ${SALESMAN_MAX_BACKDATE_DAYS} days.`,
    );
    err.statusCode = 403;
    throw err;
  }

  if (diffDays === 0) {
    return {
      effectiveDate: now,
      isBackdated: false,
      saleDateYmd: todayYmd,
    };
  }

  // 12:00:00 Asia/Kuwait (UTC+3) = 09:00:00 UTC -> sits cleanly inside Kuwait day boundaries
  const effectiveDate = new Date(Date.UTC(year, month - 1, day, 9, 0, 0, 0));
  return {
    effectiveDate,
    isBackdated: true,
    saleDateYmd: trimmed,
  };
};

/**
 * PUT /api/sales/invoices/:id
 * Allows store_owner (any branch) and branch_manager (own branch) to fully edit
 * a non-refunded, non-void invoice (date, customer, items with atomic stock reconciliation,
 * payments, notes) while recording an immutable audit history entry.
 */
export const updateInvoice = async (req, res) => {
  try {
    const schema = req.tenant.db_schema;
    if (!SCHEMA_RE.test(schema)) {
      return res.status(400).json({ message: "Invalid tenant schema." });
    }

    if (req.user.role !== "store_owner" && req.user.role !== "branch_manager") {
      return res.status(403).json({
        message: "Only store owners and branch managers can edit invoices.",
      });
    }

    const invoiceId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
      return res.status(400).json({ message: "Invalid invoice ID." });
    }

    const {
      customer_id,
      sale_date,
      items: newItemsInput,
      payments: newPaymentsInput,
      notes,
      edit_reason,
    } = req.body;

    const updatedInvoice = await sequelize.transaction(async (transaction) => {
      await sequelize.query(`SET LOCAL search_path TO "${schema}", public`, {
        transaction,
      });

      const invoice = await Invoice.schema(schema).findByPk(invoiceId, {
        lock: transaction.LOCK.UPDATE,
        transaction,
      });

      if (!invoice) {
        const err = new Error("Invoice not found.");
        err.statusCode = 404;
        throw err;
      }

      if (
        req.user.role !== "store_owner" &&
        Number(invoice.branch_id) !== Number(req.user.branch_id)
      ) {
        const err = new Error("Access denied to this invoice.");
        err.statusCode = 403;
        throw err;
      }

      if (["Void", "Refunded", "Partially Refunded"].includes(invoice.status)) {
        const err = new Error(
          `Invoices with status "${invoice.status}" cannot be edited directly.`,
        );
        err.statusCode = 400;
        throw err;
      }

      const completedRefundCount = await Refund.schema(schema).count({
        where: { invoice_id: invoice.id, status: "Completed" },
        transaction,
      });
      if (completedRefundCount > 0) {
        const err = new Error(
          "Invoices with completed refunds cannot be edited directly.",
        );
        err.statusCode = 400;
        throw err;
      }

      const previousTotal = round3(invoice.total_amount);
      const previousStatus = invoice.status;
      const previousDateYmd = toKuwaitYmdFromDate(invoice.createdAt);
      const isProforma = invoice.status === "Proforma";

      // 1. Validate optional new customer
      let finalCustomerId = invoice.customer_id;
      if (customer_id !== undefined && Number(customer_id) !== Number(invoice.customer_id)) {
        const customer = await Customer.schema(schema).findByPk(customer_id, {
          transaction,
        });
        if (!customer) {
          const err = new Error("Customer not found.");
          err.statusCode = 404;
          throw err;
        }
        if (
          req.user.role !== "store_owner" &&
          customer.branch_id &&
          Number(customer.branch_id) !== Number(req.user.branch_id)
        ) {
          const err = new Error("Selected customer belongs to another branch.");
          err.statusCode = 403;
          throw err;
        }
        finalCustomerId = customer.id;
      }

      // 2. Validate optional new sale_date
      let dateChanged = false;
      let targetCreatedAt = invoice.createdAt;
      let nextDateYmd = previousDateYmd;
      if (sale_date !== undefined && sale_date !== null && String(sale_date).trim() !== "") {
        const resolved = resolveValidatedSaleDate(sale_date, req.user.role);
        if (resolved.saleDateYmd !== previousDateYmd) {
          dateChanged = true;
          targetCreatedAt = resolved.effectiveDate;
          nextDateYmd = resolved.saleDateYmd;
        }
      }

      // 3. Reconcile items & inventory stock atomically if items were edited
      let totalMeters = round3(invoice.total_meters);
      let totalDiscount = round3(invoice.total_discount);
      let grandTotal = round3(invoice.total_amount);

      if (Array.isArray(newItemsInput)) {
        const oldItems = await InvoiceItem.schema(schema).findAll({
          where: { invoice_id: invoice.id },
          transaction,
        });

        const allInvIds = [
          ...new Set([
            ...oldItems.map((it) => Number(it.inventory_item_id)),
            ...newItemsInput.map((it) => Number(it.id)),
          ].filter((id) => Number.isInteger(id) && id > 0)),
        ].sort((a, b) => a - b);

        const lockedRows =
          allInvIds.length > 0
            ? await InventoryItem.schema(schema).findAll({
                where: { id: { [Op.in]: allInvIds } },
                order: [["id", "ASC"]],
                lock: transaction.LOCK.UPDATE,
                transaction,
              })
            : [];
        const invMap = new Map(lockedRows.map((row) => [Number(row.id), row]));
        const dirtyInvIds = new Set();

        // Step A: Restore previously deducted stock on finalized invoices
        if (!isProforma) {
          for (const oldItem of oldItems) {
            const invItem = invMap.get(Number(oldItem.inventory_item_id));
            if (!invItem) continue;
            const restored = applyRefundToStock(
              invItem,
              parseFloat(oldItem.meters) || 0,
              Math.max(1, parseInt(oldItem.quantity, 10) || 1),
            );
            if (restored.restoredMeters > 0) {
              invItem.quantity = restored.quantity;
              invItem.length_m = restored.length_m;
              invItem.status = restored.totalMeters > 0 ? "In Stock" : "Sold";
              dirtyInvIds.add(Number(invItem.id));
            }
          }
        }

        // Step B: Validate & deduct new items
        totalMeters = 0;
        totalDiscount = 0;
        grandTotal = 0;
        const replacementItems = [];

        for (const item of newItemsInput) {
          const invItem = invMap.get(Number(item.id));
          if (!invItem) {
            const err = new Error(`Inventory item with ID ${item.id} not found.`);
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
              `Item "${invItem.item_name || invItem.id}" belongs to another branch.`,
            );
            err.statusCode = 403;
            throw err;
          }

          const quantity = Math.max(1, parseInt(item.quantity, 10) || 1);
          const meters = parseFloat(item.meters);
          if (!Number.isFinite(meters) || meters <= 0) {
            const err = new Error(`Invalid length (meters) for item ${item.id}.`);
            err.statusCode = 400;
            throw err;
          }

          const pricePerMeter = parseFloat(item.price_per_meter);
          if (!Number.isFinite(pricePerMeter) || pricePerMeter <= 0) {
            const err = new Error(`Invalid price per meter for item ${item.id}.`);
            err.statusCode = 400;
            throw err;
          }

          const lineDiscount = parseFloat(item.discount || 0);
          const grossLine = round3(meters * pricePerMeter * quantity);
          if (!Number.isFinite(lineDiscount) || lineDiscount < 0 || lineDiscount > grossLine) {
            const err = new Error(`Invalid discount for item ${item.id}.`);
            err.statusCode = 400;
            throw err;
          }

          const itemTotal = round3(grossLine - lineDiscount);
          if (!(itemTotal > 0)) {
            const err = new Error(`Total price must be positive for item ${item.id}.`);
            err.statusCode = 400;
            throw err;
          }

          if (!isProforma) {
            const stockRes = applySaleToStock(invItem, meters, quantity);
            if (!stockRes.ok) {
              const err = new Error(
                stockRes.reason === "insufficient"
                  ? `Not enough stock for "${invItem.item_name || invItem.id}". Available: ${stockRes.availableMeters.toFixed(3)} m, requested: ${stockRes.soldMeters.toFixed(3)} m.`
                  : `Invalid stock calculation for item ${item.id}.`,
              );
              err.statusCode = 400;
              throw err;
            }
            invItem.quantity = stockRes.quantity;
            invItem.length_m = stockRes.length_m;
            invItem.status = stockRes.status;
            dirtyInvIds.add(Number(invItem.id));
          }

          totalMeters = round3(totalMeters + meters * quantity);
          totalDiscount = round3(totalDiscount + lineDiscount);
          grandTotal = round3(grandTotal + itemTotal);

          replacementItems.push({
            invoice_id: invoice.id,
            inventory_item_id: invItem.id,
            quantity,
            barcode: invItem.barcode || null,
            item_name: invItem.item_name,
            item_name_ar: buildAutoArabicItemName(invItem),
            fabric_type: invItem.fabric_type || null,
            color: invItem.color || null,
            unit: invItem.unit || "meter",
            meters,
            cost_per_meter_snapshot: parseFloat(invItem.cost_per_meter || 0),
            price_per_meter: pricePerMeter,
            discount: lineDiscount,
            total_price: itemTotal,
          });
        }

        // Persist updated inventory stock
        for (const invId of dirtyInvIds) {
          const invItem = invMap.get(invId);
          await invItem.save({ transaction });
        }

        await InvoiceItem.schema(schema).destroy({
          where: { invoice_id: invoice.id },
          transaction,
        });
        await InvoiceItem.schema(schema).bulkCreate(replacementItems, {
          transaction,
        });
      }

      // 4. Reconcile payments & recalculate status
      let nextStatus = invoice.status;
      if (!isProforma) {
        let totalPaid = 0;
        const tolerance = Math.max(0.01, grandTotal * 0.001);

        if (Array.isArray(newPaymentsInput)) {
          const cleanPayments = newPaymentsInput
            .filter((p) => parseFloat(p.amount) > 0)
            .map((p) => ({
              invoice_id: invoice.id,
              method: p.method,
              amount: round3(p.amount),
              reference_number: p.reference_number || null,
              createdAt: targetCreatedAt,
            }));

          totalPaid = round3(
            cleanPayments.reduce((acc, p) => acc + p.amount, 0),
          );
          if (totalPaid > grandTotal + tolerance) {
            const err = new Error(
              `Total payments (${totalPaid.toFixed(3)} KWD) cannot exceed invoice total (${grandTotal.toFixed(3)} KWD).`,
            );
            err.statusCode = 400;
            throw err;
          }

          await InvoicePayment.schema(schema).destroy({
            where: { invoice_id: invoice.id },
            transaction,
          });
          if (cleanPayments.length > 0) {
            await InvoicePayment.schema(schema).bulkCreate(cleanPayments, {
              transaction,
            });
          }
        } else {
          const existingPayments = await InvoicePayment.schema(schema).findAll({
            where: { invoice_id: invoice.id },
            transaction,
          });
          totalPaid = round3(
            existingPayments.reduce((acc, p) => acc + (parseFloat(p.amount) || 0), 0),
          );
          if (totalPaid > grandTotal + tolerance) {
            const err = new Error(
              `Existing payments (${totalPaid.toFixed(3)} KWD) exceed the new invoice total (${grandTotal.toFixed(3)} KWD). Please adjust payments as well.`,
            );
            err.statusCode = 400;
            throw err;
          }
          if (dateChanged && existingPayments.length > 0) {
            // Keep same-day initial payments aligned with the moved invoice date
            await sequelize.query(
              `UPDATE "${schema}".invoice_payments
               SET created_at = :newDate, updated_at = NOW()
               WHERE invoice_id = :invoiceId`,
              {
                replacements: { newDate: targetCreatedAt, invoiceId: invoice.id },
                transaction,
              },
            );
          }
        }

        if (totalPaid <= 0.0005) {
          nextStatus = "Unpaid";
        } else if (Math.abs(totalPaid - grandTotal) <= tolerance) {
          nextStatus = "Paid";
        } else {
          nextStatus = "Partially Paid";
        }
      }

      // 5. Append audit entry & persist invoice
      const now = new Date();
      const prevHistory = Array.isArray(invoice.edit_history)
        ? invoice.edit_history
        : [];
      const auditEntry = {
        edited_at: now.toISOString(),
        edited_by: req.user.id,
        edited_by_name: req.user.full_name || req.user.username || "Manager",
        reason: edit_reason ? String(edit_reason).trim() : null,
        previous_total: previousTotal,
        new_total: grandTotal,
        previous_status: previousStatus,
        new_status: nextStatus,
        previous_date: previousDateYmd,
        new_date: nextDateYmd,
      };
      const nextHistory = [...prevHistory, auditEntry].slice(-MAX_EDIT_HISTORY);

      await invoice.update(
        {
          customer_id: finalCustomerId,
          total_meters: totalMeters,
          total_discount: totalDiscount,
          total_amount: grandTotal,
          status: nextStatus,
          ...(notes !== undefined ? { notes } : {}),
          pdf_path: null,
          recorded_at: invoice.recorded_at || invoice.createdAt,
          edited_at: now,
          edited_by: req.user.id,
          edit_reason: auditEntry.reason,
          edit_history: nextHistory,
        },
        { transaction },
      );

      if (dateChanged) {
        await sequelize.query(
          `UPDATE "${schema}".invoices
           SET created_at = :newDate, updated_at = NOW()
           WHERE id = :invoiceId`,
          {
            replacements: { newDate: targetCreatedAt, invoiceId: invoice.id },
            transaction,
          },
        );
      }

      const reloaded = await Invoice.schema(schema).findByPk(invoice.id, {
        include: [
          { model: InvoiceItem.schema(schema), as: "items" },
          { model: InvoicePayment.schema(schema), as: "payments" },
          {
            model: Customer.schema(schema),
            as: "customer",
            attributes: ["id", "full_name", "phone", "email"],
          },
          {
            model: Branch.schema(schema),
            as: "branch",
            attributes: ["id", "name", "location", "phone", "logo_url"],
          },
          {
            model: User.schema(schema),
            as: "creator",
            attributes: ["id", "full_name"],
          },
        ],
        transaction,
      });

      return enrichInvoiceWithPaymentSummary(reloaded);
    });

    await invalidateDashboardCache(req.tenant.slug);

    return res.json({
      success: true,
      message: "Invoice updated successfully.",
      data: updatedInvoice,
    });
  } catch (error) {
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    logger.error("Update invoice error", {
      component: "sales",
      invoiceId: req?.params?.id,
      error: error?.message,
      stack: error?.stack,
    });
    return res
      .status(500)
      .json({ message: "Failed to update invoice. Please try again." });
  }
};
