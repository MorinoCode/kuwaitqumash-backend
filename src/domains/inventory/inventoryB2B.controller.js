import { Op } from "sequelize";
import sequelize from "../../config/database.js";
import Branch from "../store/branch.model.js";
import InventoryItem from "./item.model.js";
import Invoice from "../sales/invoice.model.js";
import InvoiceItem from "../sales/invoice-item.model.js";
import {
  buildBranchVisibilityLiteral,
  parseBranchIdList,
} from "./inventorySharing.helper.js";
import { applyRefundToStock } from "../../utils/stock.js";
import {
  generateUniqueBarcode,
  generateUniqueSku,
  normalizeSku,
} from "../../utils/barcode.js";
import { invalidateDashboardCache } from "../../utils/dashboard-cache.js";
import logger from "../../utils/logger.js";
import { roundKwd, computeWeightedAverageCost } from "../../utils/filsMath.js";

const CSV_COLUMNS = [
  "item_name",
  "item_name_ar",
  "fabric_type",
  "composition",
  "pattern",
  "color",
  "country_of_origin",
  "width_cm",
  "unit",
  "roll_length_m",
  "length_m",
  "min_stock_level",
  "cost_per_meter",
  "price_per_meter",
  "sku",
  "description",
  "description_ar",
];

export const sanitizeCsvCell = (value) => {
  if (value === null || value === undefined) return "";
  let str = String(value);
  // Neutralize CSV formula injection in Excel/Sheets
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
};

export const serializeInventoryCsv = (items = []) => {
  const header = CSV_COLUMNS.join(",");
  const rows = items.map((item) =>
    CSV_COLUMNS.map((col) => sanitizeCsvCell(item[col])).join(","),
  );
  return `\uFEFF${[header, ...rows].join("\r\n")}`;
};

export const buildB2BInventoryPayload = (
  items = [],
  { sourceStore = "", sourceInvoiceNumber = null, includeCost = false } = {},
) => ({
  schema: "qummash-b2b-v1",
  exported_at: new Date().toISOString(),
  source_store: sourceStore || undefined,
  source_invoice_number: sourceInvoiceNumber || undefined,
  items: items.map((it) => {
    const qty = Math.max(1, parseInt(it.quantity, 10) || 1);
    const totalMeters = roundKwd((Number(it.length_m) || 0) * qty);
    return {
      item_name: it.item_name || it.fabric_type || "Fabric",
      item_name_ar: it.item_name_ar || null,
      fabric_type: it.fabric_type || "Fabric",
      composition: it.composition || null,
      pattern: it.pattern || null,
      color: it.color || null,
      country_of_origin: it.country_of_origin || null,
      width_cm: it.width_cm !== null && it.width_cm !== undefined ? Number(it.width_cm) : null,
      unit: it.unit === "roll" ? "roll" : "meter",
      roll_length_m:
        it.roll_length_m !== null && it.roll_length_m !== undefined
          ? Number(it.roll_length_m)
          : null,
      length_m: totalMeters,
      min_stock_level: Number(it.min_stock_level) || 5,
      cost_per_meter: includeCost ? roundKwd(it.cost_per_meter) : 0,
      price_per_meter: roundKwd(it.price_per_meter),
      sku: it.sku || null,
      description: it.description || null,
      description_ar: it.description_ar || null,
    };
  }),
});

/**
 * Converts a wholesale invoice into buyer-ready B2B items.
 * SECURITY: NEVER exposes the seller's confidential inventory_items.cost_per_meter!
 * Instead, the invoice's billed unit price becomes the buyer's cost_per_meter.
 */
export const buildB2BInvoiceItems = (invoiceItems = [], inventoryMap = new Map()) => {
  return invoiceItems
    .map((line) => {
      const inv = line.inventory_item_id
        ? inventoryMap.get(Number(line.inventory_item_id))
        : null;
      const qty = Math.max(1, parseInt(line.quantity, 10) || 1);
      const lineMeters = roundKwd((Number(line.meters) || 0) * qty);
      if (!(lineMeters > 0)) return null;

      const billedTotal = Number(line.total_price);
      const billedUnitPrice =
        Number.isFinite(billedTotal) && billedTotal >= 0
          ? roundKwd(billedTotal / lineMeters)
          : roundKwd(line.price_per_meter || line.unit_price || 0);

      return {
        item_name:
          line.item_name || inv?.item_name || inv?.fabric_type || "Fabric",
        item_name_ar: inv?.item_name_ar || null,
        fabric_type: inv?.fabric_type || "Fabric",
        composition: inv?.composition || null,
        pattern: inv?.pattern || null,
        color: inv?.color || null,
        country_of_origin: inv?.country_of_origin || null,
        width_cm:
          inv?.width_cm !== null && inv?.width_cm !== undefined
            ? Number(inv.width_cm)
            : null,
        unit: inv?.unit === "roll" ? "roll" : "meter",
        roll_length_m:
          inv?.roll_length_m !== null && inv?.roll_length_m !== undefined
            ? Number(inv.roll_length_m)
            : null,
        length_m: lineMeters,
        min_stock_level: Number(inv?.min_stock_level) || 5,
        cost_per_meter: billedUnitPrice,
        price_per_meter: 0,
        sku: inv?.sku || null,
        description: inv?.description || null,
        description_ar: inv?.description_ar || null,
      };
    })
    .filter(Boolean);
};

export const exportInventory = async (req, res) => {
  try {
    const schema = req.tenant.db_schema;
    const {
      format = "json",
      branch_id,
      status = "In Stock",
      ids,
      include_cost = "false",
    } = req.query;

    const where = {};
    const andConditions = [];

    if (status && status !== "All") {
      where.status = status;
    }

    if (ids) {
      const idList = parseBranchIdList(ids);
      if (idList.length > 0) {
        where.id = { [Op.in]: idList };
      }
    }

    if (req.user.role !== "store_owner") {
      if (!req.user.branch_id) {
        return res.status(403).json({ message: "User is not assigned to a branch." });
      }
      const vis = buildBranchVisibilityLiteral(schema, [req.user.branch_id]);
      if (vis) andConditions.push(vis);
    } else if (branch_id && Number.parseInt(branch_id, 10) > 0) {
      const vis = buildBranchVisibilityLiteral(schema, [branch_id]);
      if (vis) andConditions.push(vis);
    }

    if (andConditions.length > 0) {
      where[Op.and] = andConditions;
    }

    const rows = await InventoryItem.schema(schema).findAll({
      where,
      order: [["created_at", "DESC"]],
      limit: 2000,
    });

    const payload = buildB2BInventoryPayload(rows, {
      sourceStore: req.tenant.name || req.tenant.slug,
      includeCost: String(include_cost).toLowerCase() === "true",
    });

    const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");

    if (String(format).toLowerCase() === "csv") {
      const csv = serializeInventoryCsv(payload.items);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="qummash-inventory-${dateStamp}.csv"`,
      );
      return res.send(csv);
    }

    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="qummash-inventory-${dateStamp}.json"`,
    );
    return res.send(JSON.stringify(payload, null, 2));
  } catch (error) {
    logger.error("Export Inventory Error", {
      component: "inventory",
      error: error?.message,
      stack: error?.stack,
    });
    res.status(500).json({ message: "Failed to export inventory." });
  }
};

export const exportInvoiceB2B = async (req, res) => {
  try {
    const schema = req.tenant.db_schema;
    const invoiceId = Number.parseInt(req.params.id, 10);
    const { format = "json" } = req.query;

    if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
      return res.status(400).json({ message: "Invalid invoice ID." });
    }

    const invoice = await Invoice.schema(schema).findByPk(invoiceId, {
      include: [{ model: InvoiceItem.schema(schema), as: "items" }],
    });

    if (!invoice) {
      return res.status(404).json({ message: "Invoice not found." });
    }

    if (
      req.user.role !== "store_owner" &&
      Number(invoice.branch_id) !== Number(req.user.branch_id)
    ) {
      return res.status(403).json({ message: "Access denied." });
    }

    const invItemIds = [
      ...new Set(
        (invoice.items || [])
          .map((i) => Number(i.inventory_item_id))
          .filter((id) => Number.isInteger(id) && id > 0),
      ),
    ];

    const invItems =
      invItemIds.length > 0
        ? await InventoryItem.schema(schema).findAll({
            where: { id: { [Op.in]: invItemIds } },
            attributes: [
              "id",
              "item_name",
              "item_name_ar",
              "fabric_type",
              "composition",
              "pattern",
              "color",
              "country_of_origin",
              "width_cm",
              "unit",
              "roll_length_m",
              "min_stock_level",
              "sku",
              "description",
              "description_ar",
            ],
          })
        : [];

    const invMap = new Map(invItems.map((it) => [Number(it.id), it]));
    const b2bItems = buildB2BInvoiceItems(invoice.items || [], invMap);

    const payload = {
      schema: "qummash-b2b-v1",
      exported_at: new Date().toISOString(),
      source_store: req.tenant.name || req.tenant.slug,
      source_invoice_number: invoice.invoice_number,
      items: b2bItems,
    };

    const safeNumber = String(invoice.invoice_number || invoice.id).replace(
      /[^a-zA-Z0-9_-]/g,
      "_",
    );

    if (String(format).toLowerCase() === "csv") {
      const csv = serializeInventoryCsv(b2bItems);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="b2b-invoice-${safeNumber}.csv"`,
      );
      return res.send(csv);
    }

    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="b2b-invoice-${safeNumber}.json"`,
    );
    return res.send(JSON.stringify(payload, null, 2));
  } catch (error) {
    logger.error("Export Invoice B2B Error", {
      component: "sales",
      error: error?.message,
      stack: error?.stack,
    });
    res.status(500).json({ message: "Failed to export B2B invoice transfer file." });
  }
};

export const importInventory = async (req, res) => {
  try {
    const schema = req.tenant.db_schema;
    const { items = [], branch_id, merge_by_sku = true } = req.body;

    let targetBranchId;
    if (req.user.role === "store_owner") {
      if (branch_id) {
        const branch = await Branch.schema(schema).findByPk(branch_id);
        if (!branch) {
          return res.status(404).json({ message: "Target branch not found." });
        }
        targetBranchId = branch.id;
      } else {
        const primaryBranch =
          (await Branch.schema(schema).findOne({ where: { is_main: true } })) ||
          (await Branch.schema(schema).findOne({ order: [["id", "ASC"]] }));
        if (!primaryBranch) {
          return res.status(400).json({ message: "No branch exists in this store." });
        }
        targetBranchId = primaryBranch.id;
      }
    } else {
      if (!req.user.branch_id) {
        return res.status(403).json({ message: "User is not assigned to a branch." });
      }
      if (branch_id && Number(branch_id) !== Number(req.user.branch_id)) {
        return res.status(403).json({
          message: "Staff can only import inventory into their own branch.",
        });
      }
      targetBranchId = Number(req.user.branch_id);
    }

    const summary = await sequelize.transaction(async (transaction) => {
      const InventoryModel = InventoryItem.schema(schema);
      let createdCount = 0;
      let mergedCount = 0;
      const importedItems = [];

      for (const raw of items) {
        const fabricType = String(raw.fabric_type || "Fabric").trim().substring(0, 100);
        const itemName = String(raw.item_name || fabricType).trim().substring(0, 255);
        const incomingMeters = roundKwd(raw.length_m);
        if (!(incomingMeters > 0)) continue;

        const cleanSku = raw.sku ? normalizeSku(String(raw.sku)) : null;
        let existingBySku = null;

        if (cleanSku) {
          existingBySku = await InventoryModel.findOne({
            where: { branch_id: targetBranchId, sku: cleanSku },
            lock: transaction.LOCK.UPDATE,
            transaction,
          });
        }

        if (existingBySku && merge_by_sku) {
          const existingQty = Math.max(0, Number.parseInt(existingBySku.quantity, 10) || 0);
          const existingPerRoll = Math.max(0, Number(existingBySku.length_m) || 0);
          const existingMeters = roundKwd(existingQty * existingPerRoll);
          const incomingCost = roundKwd(raw.cost_per_meter || 0);
          const newWeightedCost = computeWeightedAverageCost(
            existingMeters,
            existingBySku.cost_per_meter,
            incomingMeters,
            incomingCost,
          );

          const restored = applyRefundToStock(existingBySku, incomingMeters, 1);
          const updateFields = {
            quantity: restored.quantity,
            length_m: restored.length_m,
            cost_per_meter: newWeightedCost,
            status: "In Stock",
          };
          if (Number(raw.price_per_meter) > 0) {
            updateFields.price_per_meter = roundKwd(raw.price_per_meter);
          }
          await existingBySku.update(updateFields, { transaction });
          mergedCount += 1;
          importedItems.push(existingBySku);
          continue;
        }

        const freshBarcode = await generateUniqueBarcode(InventoryModel);
        let finalSku = cleanSku;
        if (!finalSku || existingBySku) {
          finalSku = await generateUniqueSku(
            InventoryModel,
            fabricType,
            raw.pattern,
            raw.color,
            targetBranchId,
          );
        }

        const created = await InventoryModel.create(
          {
            fabric_type: fabricType,
            item_name: itemName,
            item_name_ar: raw.item_name_ar
              ? String(raw.item_name_ar).trim().substring(0, 255)
              : null,
            composition: raw.composition
              ? String(raw.composition).trim().substring(0, 150)
              : null,
            pattern: raw.pattern ? String(raw.pattern).trim().substring(0, 100) : null,
            color: raw.color ? String(raw.color).trim().substring(0, 100) : null,
            country_of_origin: raw.country_of_origin
              ? String(raw.country_of_origin).trim().substring(0, 100)
              : null,
            width_cm:
              raw.width_cm !== null && raw.width_cm !== undefined
                ? Number(raw.width_cm)
                : null,
            unit: raw.unit === "roll" ? "roll" : "meter",
            roll_length_m:
              raw.roll_length_m !== null && raw.roll_length_m !== undefined
                ? Number(raw.roll_length_m)
                : null,
            length_m: incomingMeters,
            quantity: 1,
            min_stock_level: Number(raw.min_stock_level) || 5,
            cost_per_meter: roundKwd(raw.cost_per_meter || 0),
            price_per_meter: roundKwd(raw.price_per_meter || 0),
            barcode: freshBarcode,
            sku: finalSku,
            description: raw.description
              ? String(raw.description).trim().substring(0, 5000)
              : null,
            description_ar: raw.description_ar
              ? String(raw.description_ar).trim().substring(0, 5000)
              : null,
            branch_id: targetBranchId,
            is_shared_all_branches: false,
            created_by: req.user.id,
            status: "In Stock",
          },
          { transaction },
        );

        createdCount += 1;
        importedItems.push(created);
      }

      return {
        created: createdCount,
        merged: mergedCount,
        total: createdCount + mergedCount,
        items: importedItems,
      };
    });

    await invalidateDashboardCache(req.tenant.slug);

    res.status(201).json({
      success: true,
      message: `Imported ${summary.total} fabric item(s) successfully.`,
      data: summary,
    });
  } catch (error) {
    logger.error("Import Inventory Error", {
      component: "inventory",
      error: error?.message,
      stack: error?.stack,
    });
    res.status(500).json({ message: "Failed to import inventory items." });
  }
};
