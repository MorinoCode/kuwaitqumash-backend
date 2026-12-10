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
import {
  toFils,
  fromFils,
  roundKwd,
  sumToFils,
  computeLineGrossFils,
} from "../../utils/filsMath.js";

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SCHEMA_RE = /^[a-zA-Z0-9_]+$/;
const SALESMAN_MAX_BACKDATE_DAYS = 30;
const MAX_EDIT_HISTORY = 30;
const FILS_TOLERANCE = 1; // 1 fils = 0.001 KWD
const INITIAL_PAYMENT_WINDOW_MS = 2 * 60 * 1000;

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

      const previousTotal = roundKwd(invoice.total_amount);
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
      let totalMeters = roundKwd(invoice.total_meters);
      let totalDiscountFils = toFils(invoice.total_discount);
      let grandTotalFils = toFils(invoice.total_amount);

      if (Array.isArray(newItemsInput)) {
        const oldItems = await InvoiceItem.schema(schema).findAll({
          where: { invoice_id: invoice.id },
          order: [["id", "ASC"]],
          transaction,
        });

        // Preserve historical cost snapshots for items already on the invoice
        const oldCostByInvId = new Map();
        for (const oldItem of oldItems) {
          const invId = Number(oldItem.inventory_item_id);
          if (!oldCostByInvId.has(invId)) {
            oldCostByInvId.set(invId, roundKwd(oldItem.cost_per_meter_snapshot ?? 0));
          }
        }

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
        totalDiscountFils = 0;
        grandTotalFils = 0;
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

          const rawDiscount = parseFloat(item.discount || 0);
          const lineDiscountFils = toFils(rawDiscount);
          const lineDiscount = fromFils(lineDiscountFils);
          const grossLineFils = computeLineGrossFils(meters, pricePerMeter, quantity);
          if (!Number.isFinite(rawDiscount) || rawDiscount < 0 || lineDiscountFils > grossLineFils) {
            const err = new Error(`Invalid discount for item ${item.id}.`);
            err.statusCode = 400;
            throw err;
          }

          const itemTotalFils = grossLineFils - lineDiscountFils;
          const itemTotal = fromFils(itemTotalFils);
          if (itemTotalFils <= 0) {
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

          totalMeters = roundKwd(totalMeters + meters * quantity);
          totalDiscountFils += lineDiscountFils;
          grandTotalFils += itemTotalFils;

          const costSnapshot = oldCostByInvId.has(Number(invItem.id))
            ? oldCostByInvId.get(Number(invItem.id))
            : roundKwd(invItem.cost_per_meter || 0);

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
            cost_per_meter_snapshot: costSnapshot,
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

      const totalDiscount = fromFils(totalDiscountFils);
      const grandTotal = fromFils(grandTotalFils);

      // 4. Reconcile payments & recalculate status
      let nextStatus = invoice.status;
      if (!isProforma) {
        const existingPayments = await InvoicePayment.schema(schema).findAll({
          where: { invoice_id: invoice.id },
          order: [["id", "ASC"]],
          transaction,
        });

        const oldInvoiceCreatedAtMs = new Date(invoice.createdAt).getTime();
        const isInitialPayment = (pay) => {
          const pMs = new Date(pay?.createdAt).getTime();
          return (
            Number.isFinite(oldInvoiceCreatedAtMs) &&
            Number.isFinite(pMs) &&
            Math.abs(pMs - oldInvoiceCreatedAtMs) <= INITIAL_PAYMENT_WINDOW_MS
          );
        };
        const hasSubsequentInstallments = existingPayments.some(
          (p) => !isInitialPayment(p),
        );

        let totalPaidFils = 0;

        if (Array.isArray(newPaymentsInput)) {
          const filteredPayments = newPaymentsInput
            .map((p) => ({
              method: p.method,
              amount: roundKwd(p.amount),
              reference_number: p.reference_number || null,
            }))
            .filter((p) => toFils(p.amount) > 0);

          totalPaidFils = sumToFils(filteredPayments.map((p) => p.amount));
          const totalPaid = fromFils(totalPaidFils);
          if (totalPaidFils > grandTotalFils + FILS_TOLERANCE) {
            const err = new Error(
              `Total payments (${totalPaid.toFixed(3)} KWD) cannot exceed invoice total (${grandTotal.toFixed(3)} KWD).`,
            );
            err.statusCode = 400;
            throw err;
          }

          const exactCountAndAmountsMatch =
            filteredPayments.length === existingPayments.length &&
            filteredPayments.every(
              (p, idx) => toFils(p.amount) === toFils(existingPayments[idx].amount),
            );

          const cleanPayments = filteredPayments.map((p, idx) => {
            let resolvedCreatedAt;
            if (!dateChanged) {
              if (exactCountAndAmountsMatch) {
                resolvedCreatedAt = existingPayments[idx].createdAt;
              } else if (
                idx < existingPayments.length &&
                toFils(p.amount) === toFils(existingPayments[idx].amount)
              ) {
                resolvedCreatedAt = existingPayments[idx].createdAt;
              } else if (idx < existingPayments.length) {
                resolvedCreatedAt = isInitialPayment(existingPayments[idx])
                  ? targetCreatedAt
                  : existingPayments[idx].createdAt;
              } else {
                resolvedCreatedAt = hasSubsequentInstallments
                  ? new Date()
                  : targetCreatedAt;
              }
            } else {
              if (
                idx < existingPayments.length &&
                !isInitialPayment(existingPayments[idx]) &&
                toFils(p.amount) === toFils(existingPayments[idx].amount)
              ) {
                resolvedCreatedAt = existingPayments[idx].createdAt;
              } else {
                resolvedCreatedAt = targetCreatedAt;
              }
            }

            return {
              invoice_id: invoice.id,
              method: p.method,
              amount: p.amount,
              reference_number: p.reference_number,
              createdAt: resolvedCreatedAt,
            };
          });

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
          totalPaidFils = sumToFils(existingPayments.map((p) => p.amount));
          const totalPaid = fromFils(totalPaidFils);
          if (totalPaidFils > grandTotalFils + FILS_TOLERANCE) {
            const err = new Error(
              `Existing payments (${totalPaid.toFixed(3)} KWD) exceed the new invoice total (${grandTotal.toFixed(3)} KWD). Please adjust payments as well.`,
            );
            err.statusCode = 400;
            throw err;
          }
          if (dateChanged && existingPayments.length > 0) {
            // Only shift initial checkout payments (within 2 minutes of original invoice createdAt);
            // preserve timestamps of subsequent installment collections.
            const initialPaymentIds = existingPayments
              .filter((p) => isInitialPayment(p))
              .map((p) => Number(p.id))
              .filter((id) => Number.isInteger(id) && id > 0);
            if (initialPaymentIds.length > 0) {
              await sequelize.query(
                `UPDATE "${schema}".invoice_payments
                 SET created_at = :newDate, updated_at = NOW()
                 WHERE invoice_id = :invoiceId AND id IN (:paymentIds)`,
                {
                  replacements: {
                    newDate: targetCreatedAt,
                    invoiceId: invoice.id,
                    paymentIds: initialPaymentIds,
                  },
                  transaction,
                },
              );
            }
          }
        }

        if (totalPaidFils <= 0) {
          nextStatus = "Unpaid";
        } else if (Math.abs(totalPaidFils - grandTotalFils) <= FILS_TOLERANCE) {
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
