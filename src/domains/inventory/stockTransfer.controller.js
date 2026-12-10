import crypto from "crypto";
import { Op } from "sequelize";
import sequelize from "../../config/database.js";
import Branch from "../store/branch.model.js";
import User from "../auth/user.model.js";
import InventoryItem from "./item.model.js";
import StockTransfer from "./stock-transfer.model.js";
import StockTransferItem from "./stock-transfer-item.model.js";
import { applySaleToStock, applyRefundToStock } from "../../utils/stock.js";
import { generateUniqueBarcode, generateUniqueSku } from "../../utils/barcode.js";
import { invalidateDashboardCache } from "../../utils/dashboard-cache.js";
import logger from "../../utils/logger.js";
import { roundKwd, computeWeightedAverageCost } from "../../utils/filsMath.js";

export const generateTransferNumber = () => {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  const d = String(now.getUTCDate()).padStart(2, "0");
  const suffix = crypto.randomBytes(2).toString("hex").toUpperCase();
  return `TR-${y}${m}${d}-${suffix}`;
};

export const buildItemSnapshot = (item) => ({
  item_name: item.item_name || null,
  item_name_ar: item.item_name_ar || null,
  fabric_type: item.fabric_type || "",
  composition: item.composition || null,
  pattern: item.pattern || null,
  color: item.color || null,
  country_of_origin: item.country_of_origin || null,
  width_cm: item.width_cm !== null && item.width_cm !== undefined ? Number(item.width_cm) : null,
  unit: item.unit === "roll" ? "roll" : "meter",
  roll_length_m:
    item.roll_length_m !== null && item.roll_length_m !== undefined
      ? Number(item.roll_length_m)
      : null,
  min_stock_level: Number(item.min_stock_level) || 5,
  cost_per_meter: roundKwd(item.cost_per_meter || 0),
  price_per_meter: roundKwd(item.price_per_meter || 0),
  sku: item.sku || null,
  barcode: item.barcode || null,
  description: item.description || null,
  description_ar: item.description_ar || null,
});

export const mergeTransferItemsInput = (items = []) => {
  const map = new Map();
  for (const row of items) {
    const id = Number.parseInt(row.inventory_item_id, 10);
    const meters = roundKwd(row.meters);
    if (!Number.isInteger(id) || id <= 0 || !(meters > 0)) continue;
    map.set(id, roundKwd((map.get(id) || 0) + meters));
  }
  return [...map.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([inventory_item_id, meters]) => ({ inventory_item_id, meters }));
};

/**
 * Lightweight branch directory accessible to all authenticated roles
 * so any staff member can pick a destination branch for stock transfers.
 */
export const getBranchesDirectory = async (req, res) => {
  try {
    const schema = req.tenant.db_schema;
    const branches = await Branch.schema(schema).findAll({
      attributes: ["id", "name", "location", "is_main"],
      order: [
        ["is_main", "DESC"],
        ["id", "ASC"],
      ],
    });
    res.json({ success: true, data: branches });
  } catch (error) {
    logger.error("Get Branches Directory Error", {
      component: "inventory",
      error: error?.message,
    });
    res.status(500).json({ message: "Failed to fetch branches." });
  }
};

export const getTransfers = async (req, res) => {
  try {
    const schema = req.tenant.db_schema;
    const {
      status,
      branch_id,
      direction = "all",
      page = 1,
      limit = 25,
    } = req.query;

    const pageNum = Math.max(1, Number.parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 25));
    const offset = (pageNum - 1) * limitNum;

    const where = {};
    if (status && ["pending", "received", "cancelled"].includes(String(status))) {
      where.status = String(status);
    }

    const scopeBranchId =
      req.user.role === "store_owner"
        ? branch_id && Number.parseInt(branch_id, 10) > 0
          ? Number.parseInt(branch_id, 10)
          : null
        : Number(req.user.branch_id);

    if (req.user.role !== "store_owner" && !scopeBranchId) {
      return res.status(403).json({ message: "User is not assigned to a branch." });
    }

    if (scopeBranchId) {
      if (direction === "outgoing") {
        where.from_branch_id = scopeBranchId;
      } else if (direction === "incoming") {
        where.to_branch_id = scopeBranchId;
      } else {
        where[Op.or] = [
          { from_branch_id: scopeBranchId },
          { to_branch_id: scopeBranchId },
        ];
      }
    }

    let result;
    try {
      result = await StockTransfer.schema(schema).findAndCountAll({
        where,
        include: [
          {
            model: Branch.schema(schema),
            as: "from_branch",
            attributes: ["id", "name", "is_main"],
          },
          {
            model: Branch.schema(schema),
            as: "to_branch",
            attributes: ["id", "name", "is_main"],
          },
          {
            model: User.schema(schema),
            as: "creator",
            attributes: ["id", "full_name", "username"],
          },
          {
            model: User.schema(schema),
            as: "receiver",
            attributes: ["id", "full_name", "username"],
          },
          {
            model: User.schema(schema),
            as: "canceller",
            attributes: ["id", "full_name", "username"],
          },
          {
            model: StockTransferItem.schema(schema),
            as: "items",
          },
        ],
        distinct: true,
        order: [["created_at", "DESC"]],
        limit: limitNum,
        offset,
      });
    } catch (err) {
      if (err?.original?.code === "42P01" || err?.parent?.code === "42P01") {
        return res.json({
          success: true,
          data: [],
          pagination: {
            totalItems: 0,
            totalPages: 0,
            currentPage: pageNum,
            limit: limitNum,
          },
        });
      }
      throw err;
    }

    res.json({
      success: true,
      data: result.rows,
      pagination: {
        totalItems: result.count,
        totalPages: Math.ceil(result.count / limitNum),
        currentPage: pageNum,
        limit: limitNum,
      },
    });
  } catch (error) {
    logger.error("Get Transfers Error", {
      component: "inventory",
      error: error?.message,
      stack: error?.stack,
    });
    res.status(500).json({ message: "Failed to load stock transfers." });
  }
};

export const createTransfer = async (req, res) => {
  try {
    const schema = req.tenant.db_schema;
    const { from_branch_id, to_branch_id, notes, items } = req.body;

    const mergedItems = mergeTransferItemsInput(items);
    if (mergedItems.length === 0) {
      return res
        .status(400)
        .json({ message: "At least one valid fabric item and positive meters are required." });
    }

    const destBranchId = Number.parseInt(to_branch_id, 10);
    let sourceBranchId;

    if (req.user.role === "store_owner") {
      sourceBranchId = from_branch_id
        ? Number.parseInt(from_branch_id, 10)
        : Number(req.user.branch_id);
    } else {
      if (!req.user.branch_id) {
        return res.status(403).json({ message: "User is not assigned to a branch." });
      }
      if (from_branch_id && Number(from_branch_id) !== Number(req.user.branch_id)) {
        return res.status(403).json({
          message: "Staff can only transfer stock out of their own branch.",
        });
      }
      sourceBranchId = Number(req.user.branch_id);
    }

    if (!Number.isInteger(sourceBranchId) || sourceBranchId <= 0) {
      return res.status(400).json({ message: "Valid source branch is required." });
    }
    if (!Number.isInteger(destBranchId) || destBranchId <= 0) {
      return res.status(400).json({ message: "Valid destination branch is required." });
    }
    if (sourceBranchId === destBranchId) {
      return res
        .status(400)
        .json({ message: "Source and destination branches must be different." });
    }

    const createdTransfer = await sequelize.transaction(async (transaction) => {
      const branches = await Branch.schema(schema).findAll({
        where: { id: { [Op.in]: [sourceBranchId, destBranchId] } },
        transaction,
      });
      if (branches.length !== 2) {
        const err = new Error("Source or destination branch was not found.");
        err.statusCode = 404;
        throw err;
      }

      const itemIds = mergedItems.map((r) => r.inventory_item_id);
      const lockedItems = await InventoryItem.schema(schema).findAll({
        where: { id: { [Op.in]: itemIds } },
        order: [["id", "ASC"]],
        lock: transaction.LOCK.UPDATE,
        transaction,
      });

      const lockedMap = new Map(lockedItems.map((it) => [Number(it.id), it]));

      const preparedTransferItems = [];
      for (const reqItem of mergedItems) {
        const sourceItem = lockedMap.get(reqItem.inventory_item_id);
        if (!sourceItem) {
          const err = new Error(`Inventory item #${reqItem.inventory_item_id} not found.`);
          err.statusCode = 404;
          throw err;
        }
        if (Number(sourceItem.branch_id) !== sourceBranchId) {
          const err = new Error(
            `Item "${sourceItem.item_name || sourceItem.id}" does not belong to the source branch.`,
          );
          err.statusCode = 400;
          throw err;
        }

        const deduction = applySaleToStock(sourceItem, reqItem.meters, 1);
        if (!deduction.ok) {
          const err = new Error(
            deduction.reason === "insufficient"
              ? `Insufficient stock for "${sourceItem.item_name || sourceItem.id}". Available: ${deduction.availableMeters.toFixed(3)} m, requested: ${deduction.soldMeters.toFixed(3)} m.`
              : `Invalid meters for item "${sourceItem.item_name || sourceItem.id}".`,
          );
          err.statusCode = 400;
          throw err;
        }

        await sourceItem.update(
          {
            quantity: deduction.quantity,
            length_m: deduction.length_m,
            status: deduction.status,
          },
          { transaction },
        );

        preparedTransferItems.push({
          source_item_id: sourceItem.id,
          meters: reqItem.meters,
          cost_per_meter: roundKwd(sourceItem.cost_per_meter || 0),
          item_snapshot: buildItemSnapshot(sourceItem),
        });
      }

      const transfer = await StockTransfer.schema(schema).create(
        {
          transfer_number: generateTransferNumber(),
          from_branch_id: sourceBranchId,
          to_branch_id: destBranchId,
          status: "pending",
          notes: notes ? String(notes).trim().substring(0, 1000) : null,
          created_by: req.user.id,
        },
        { transaction },
      );

      await StockTransferItem.schema(schema).bulkCreate(
        preparedTransferItems.map((pi) => ({
          ...pi,
          transfer_id: transfer.id,
        })),
        { transaction },
      );

      return StockTransfer.schema(schema).findByPk(transfer.id, {
        include: [
          { model: Branch.schema(schema), as: "from_branch", attributes: ["id", "name", "is_main"] },
          { model: Branch.schema(schema), as: "to_branch", attributes: ["id", "name", "is_main"] },
          { model: User.schema(schema), as: "creator", attributes: ["id", "full_name", "username"] },
          { model: StockTransferItem.schema(schema), as: "items" },
        ],
        transaction,
      });
    });

    await invalidateDashboardCache(req.tenant.slug);

    res.status(201).json({
      success: true,
      message: "Stock transfer created and dispatched.",
      data: createdTransfer,
    });
  } catch (error) {
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    logger.error("Create Transfer Error", {
      component: "inventory",
      error: error?.message,
      stack: error?.stack,
    });
    res.status(500).json({ message: "Failed to create stock transfer." });
  }
};

export const receiveTransfer = async (req, res) => {
  try {
    const schema = req.tenant.db_schema;
    const transferId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(transferId) || transferId <= 0) {
      return res.status(400).json({ message: "Invalid transfer ID." });
    }

    const updatedTransfer = await sequelize.transaction(async (transaction) => {
      const transfer = await StockTransfer.schema(schema).findByPk(transferId, {
        lock: transaction.LOCK.UPDATE,
        transaction,
      });

      if (!transfer) {
        const err = new Error("Stock transfer not found.");
        err.statusCode = 404;
        throw err;
      }

      if (
        req.user.role !== "store_owner" &&
        Number(req.user.branch_id) !== Number(transfer.to_branch_id)
      ) {
        const err = new Error(
          "Only destination branch staff or the store owner can receive this transfer.",
        );
        err.statusCode = 403;
        throw err;
      }

      if (transfer.status !== "pending") {
        const err = new Error(
          `Transfer is already ${transfer.status} and cannot be received.`,
        );
        err.statusCode = 400;
        throw err;
      }

      const transferItems = await StockTransferItem.schema(schema).findAll({
        where: { transfer_id: transfer.id },
        order: [["id", "ASC"]],
        transaction,
      });

      const InventoryModel = InventoryItem.schema(schema);

      for (const tItem of transferItems) {
        const snap = tItem.item_snapshot || {};
        const incomingMeters = roundKwd(tItem.meters);
        const typedCost = roundKwd(tItem.cost_per_meter || 0);
        const snapCost = roundKwd(snap.cost_per_meter || 0);
        const incomingCost = typedCost > 0 ? typedCost : snapCost;

        // Smart deduplication: 1) match by canonical SKU in destination branch
        let destItem = null;
        if (snap.sku) {
          destItem = await InventoryModel.findOne({
            where: {
              branch_id: transfer.to_branch_id,
              sku: snap.sku,
            },
            lock: transaction.LOCK.UPDATE,
            transaction,
          });
        }

        // 2) fallback match by exact fabric attributes in destination branch
        if (!destItem && snap.fabric_type) {
          destItem = await InventoryModel.findOne({
            where: {
              branch_id: transfer.to_branch_id,
              fabric_type: snap.fabric_type,
              item_name: snap.item_name ?? null,
              pattern: snap.pattern ?? null,
              color: snap.color ?? null,
              composition: snap.composition ?? null,
              unit: snap.unit === "roll" ? "roll" : "meter",
            },
            lock: transaction.LOCK.UPDATE,
            transaction,
          });
        }

        if (destItem) {
          const destQty = Math.max(0, Number.parseInt(destItem.quantity, 10) || 0);
          const destPerRoll = Math.max(0, Number(destItem.length_m) || 0);
          const destTotalMeters = roundKwd(destQty * destPerRoll);
          const newWeightedCost = computeWeightedAverageCost(
            destTotalMeters,
            destItem.cost_per_meter,
            incomingMeters,
            incomingCost,
          );
          const restored = applyRefundToStock(destItem, incomingMeters, 1);
          await destItem.update(
            {
              quantity: restored.quantity,
              length_m: restored.length_m,
              cost_per_meter: newWeightedCost,
              status: "In Stock",
            },
            { transaction },
          );
          await tItem.update({ destination_item_id: destItem.id }, { transaction });
        } else {
          const freshBarcode = await generateUniqueBarcode(InventoryModel);
          let destSku = snap.sku || null;
          if (destSku) {
            const skuConflict = await InventoryModel.findOne({
              where: { branch_id: transfer.to_branch_id, sku: destSku },
              transaction,
            });
            if (skuConflict) {
              destSku = await generateUniqueSku(
                InventoryModel,
                snap.fabric_type,
                snap.pattern,
                snap.color,
                transfer.to_branch_id,
              );
            }
          } else {
            destSku = await generateUniqueSku(
              InventoryModel,
              snap.fabric_type,
              snap.pattern,
              snap.color,
              transfer.to_branch_id,
            );
          }

          const createdDest = await InventoryModel.create(
            {
              fabric_type: snap.fabric_type || "Fabric",
              item_name: snap.item_name || snap.fabric_type || "Transferred Fabric",
              item_name_ar: snap.item_name_ar || null,
              composition: snap.composition || null,
              pattern: snap.pattern || null,
              color: snap.color || null,
              country_of_origin: snap.country_of_origin || null,
              width_cm: snap.width_cm ?? null,
              unit: snap.unit === "roll" ? "roll" : "meter",
              roll_length_m: snap.roll_length_m ?? null,
              length_m: incomingMeters,
              quantity: 1,
              min_stock_level: Number(snap.min_stock_level) || 5,
              cost_per_meter: incomingCost,
              price_per_meter: roundKwd(snap.price_per_meter || 0),
              barcode: freshBarcode,
              sku: destSku,
              description: snap.description || null,
              description_ar: snap.description_ar || null,
              branch_id: transfer.to_branch_id,
              is_shared_all_branches: false,
              created_by: req.user.id,
              status: "In Stock",
            },
            { transaction },
          );

          await tItem.update({ destination_item_id: createdDest.id }, { transaction });
        }
      }

      await transfer.update(
        {
          status: "received",
          received_by: req.user.id,
          received_at: new Date(),
        },
        { transaction },
      );

      return StockTransfer.schema(schema).findByPk(transfer.id, {
        include: [
          { model: Branch.schema(schema), as: "from_branch", attributes: ["id", "name", "is_main"] },
          { model: Branch.schema(schema), as: "to_branch", attributes: ["id", "name", "is_main"] },
          { model: User.schema(schema), as: "creator", attributes: ["id", "full_name", "username"] },
          { model: User.schema(schema), as: "receiver", attributes: ["id", "full_name", "username"] },
          { model: StockTransferItem.schema(schema), as: "items" },
        ],
        transaction,
      });
    });

    await invalidateDashboardCache(req.tenant.slug);

    res.json({
      success: true,
      message: "Stock transfer received into destination branch.",
      data: updatedTransfer,
    });
  } catch (error) {
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    logger.error("Receive Transfer Error", {
      component: "inventory",
      error: error?.message,
      stack: error?.stack,
    });
    res.status(500).json({ message: "Failed to receive stock transfer." });
  }
};

export const cancelTransfer = async (req, res) => {
  try {
    const schema = req.tenant.db_schema;
    const transferId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(transferId) || transferId <= 0) {
      return res.status(400).json({ message: "Invalid transfer ID." });
    }

    const updatedTransfer = await sequelize.transaction(async (transaction) => {
      const transfer = await StockTransfer.schema(schema).findByPk(transferId, {
        lock: transaction.LOCK.UPDATE,
        transaction,
      });

      if (!transfer) {
        const err = new Error("Stock transfer not found.");
        err.statusCode = 404;
        throw err;
      }

      if (
        req.user.role !== "store_owner" &&
        Number(req.user.branch_id) !== Number(transfer.from_branch_id) &&
        Number(req.user.branch_id) !== Number(transfer.to_branch_id)
      ) {
        const err = new Error("Access denied.");
        err.statusCode = 403;
        throw err;
      }

      if (transfer.status !== "pending") {
        const err = new Error(
          `Transfer is already ${transfer.status} and cannot be cancelled.`,
        );
        err.statusCode = 400;
        throw err;
      }

      const transferItems = await StockTransferItem.schema(schema).findAll({
        where: { transfer_id: transfer.id },
        order: [["source_item_id", "ASC"]],
        transaction,
      });

      const sourceIds = [...new Set(transferItems.map((ti) => Number(ti.source_item_id)))];
      const lockedSources = await InventoryItem.schema(schema).findAll({
        where: { id: { [Op.in]: sourceIds } },
        order: [["id", "ASC"]],
        lock: transaction.LOCK.UPDATE,
        transaction,
      });
      const sourceMap = new Map(lockedSources.map((it) => [Number(it.id), it]));

      for (const tItem of transferItems) {
        const sourceItem = sourceMap.get(Number(tItem.source_item_id));
        if (sourceItem) {
          const restored = applyRefundToStock(sourceItem, Number(tItem.meters), 1);
          await sourceItem.update(
            {
              quantity: restored.quantity,
              length_m: restored.length_m,
              status: "In Stock",
            },
            { transaction },
          );
        }
      }

      await transfer.update(
        {
          status: "cancelled",
          cancelled_by: req.user.id,
          cancelled_at: new Date(),
        },
        { transaction },
      );

      return StockTransfer.schema(schema).findByPk(transfer.id, {
        include: [
          { model: Branch.schema(schema), as: "from_branch", attributes: ["id", "name", "is_main"] },
          { model: Branch.schema(schema), as: "to_branch", attributes: ["id", "name", "is_main"] },
          { model: User.schema(schema), as: "creator", attributes: ["id", "full_name", "username"] },
          { model: User.schema(schema), as: "canceller", attributes: ["id", "full_name", "username"] },
          { model: StockTransferItem.schema(schema), as: "items" },
        ],
        transaction,
      });
    });

    await invalidateDashboardCache(req.tenant.slug);

    res.json({
      success: true,
      message: "Stock transfer cancelled and stock restored to source branch.",
      data: updatedTransfer,
    });
  } catch (error) {
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    logger.error("Cancel Transfer Error", {
      component: "inventory",
      error: error?.message,
      stack: error?.stack,
    });
    res.status(500).json({ message: "Failed to cancel stock transfer." });
  }
};
