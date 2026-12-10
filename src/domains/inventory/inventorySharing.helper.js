import { QueryTypes } from "sequelize";
import sequelize from "../../config/database.js";
import logger from "../../utils/logger.js";

const SCHEMA_REGEX = /^[a-zA-Z0-9_]+$/;
const isSafeSchema = (schema) =>
  typeof schema === "string" && SCHEMA_REGEX.test(schema);

export const parseBranchIdList = (input) => {
  if (!input) return [];
  const raw = Array.isArray(input)
    ? input
    : String(input)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
  const set = new Set();
  for (const val of raw) {
    const num = Number.parseInt(val, 10);
    if (Number.isInteger(num) && num > 0) set.add(num);
  }
  return [...set];
};

/**
 * Returns a safe SQL predicate matching items owned by any branch in `branchIds`
 * OR shared with all branches OR explicitly shared with any branch in `branchIds`.
 * Uses EXISTS so each inventory_item row appears at most once (zero double-counting).
 */
export const buildBranchVisibilityLiteral = (schema, branchIds = []) => {
  if (!isSafeSchema(schema)) {
    throw new Error("Invalid tenant schema");
  }
  const cleanIds = parseBranchIdList(branchIds);
  if (cleanIds.length === 0) return null;
  const csv = cleanIds.join(",");
  return sequelize.literal(
    `("InventoryItem"."branch_id" IN (${csv}) OR "InventoryItem"."is_shared_all_branches" = true OR EXISTS (SELECT 1 FROM "${schema}".inventory_item_branches iib WHERE iib.inventory_item_id = "InventoryItem"."id" AND iib.branch_id IN (${csv})))`,
  );
};

/**
 * Checks whether a branch is allowed to view/sell a given inventory item
 * (either owns it, item is shared across all branches, or explicitly shared with that branch).
 */
export const canBranchAccessItem = async (
  schema,
  item,
  branchId,
  transaction = null,
) => {
  if (!item) return false;
  const targetBranchId = Number.parseInt(branchId, 10);
  if (!Number.isInteger(targetBranchId) || targetBranchId <= 0) return false;

  if (Number(item.branch_id) === targetBranchId) return true;
  if (item.is_shared_all_branches) return true;
  if (!isSafeSchema(schema)) return false;

  try {
    const rows = await sequelize.query(
      `
      SELECT 1 AS ok
      FROM "${schema}".inventory_item_branches
      WHERE inventory_item_id = :itemId
        AND branch_id = :branchId
      LIMIT 1
      `,
      {
        replacements: { itemId: Number(item.id), branchId: targetBranchId },
        type: QueryTypes.SELECT,
        ...(transaction ? { transaction } : {}),
      },
    );
    return rows.length > 0;
  } catch (error) {
    if (error?.original?.code === "42P01" || error?.parent?.code === "42P01") {
      return false;
    }
    throw error;
  }
};

/**
 * Batch-attaches `shared_branch_ids: number[]` and `is_shared_all_branches: boolean`
 * onto an array of inventory items with 1 single SQL query (zero N+1).
 */
export const attachSharedBranchesToItems = async (schema, items = []) => {
  if (!Array.isArray(items) || items.length === 0) return [];
  const plainItems = items.map((item) =>
    typeof item?.toJSON === "function" ? item.toJSON() : { ...item },
  );

  if (!isSafeSchema(schema)) {
    return plainItems.map((it) => ({
      ...it,
      is_shared_all_branches: Boolean(it.is_shared_all_branches),
      shared_branch_ids: [],
    }));
  }

  const itemIds = plainItems
    .map((it) => Number(it.id))
    .filter((id) => Number.isInteger(id) && id > 0);
  if (itemIds.length === 0) {
    return plainItems.map((it) => ({
      ...it,
      is_shared_all_branches: Boolean(it.is_shared_all_branches),
      shared_branch_ids: [],
    }));
  }

  let rows = [];
  try {
    rows = await sequelize.query(
      `
      SELECT inventory_item_id, branch_id
      FROM "${schema}".inventory_item_branches
      WHERE inventory_item_id IN (:itemIds)
      ORDER BY branch_id ASC
      `,
      {
        replacements: { itemIds },
        type: QueryTypes.SELECT,
      },
    );
  } catch (error) {
    if (error?.original?.code === "42P01" || error?.parent?.code === "42P01") {
      logger.warn(
        "inventory_item_branches table missing; returning empty shared_branch_ids until db:migrate runs",
        { component: "inventory", schema },
      );
      return plainItems.map((it) => ({
        ...it,
        is_shared_all_branches: Boolean(it.is_shared_all_branches),
        shared_branch_ids: [],
      }));
    }
    throw error;
  }

  const byItem = new Map();
  for (const row of rows) {
    const iid = Number(row.inventory_item_id);
    if (!byItem.has(iid)) byItem.set(iid, []);
    byItem.get(iid).push(Number(row.branch_id));
  }

  return plainItems.map((it) => ({
    ...it,
    is_shared_all_branches: Boolean(it.is_shared_all_branches),
    shared_branch_ids: byItem.get(Number(it.id)) || [],
  }));
};

/**
 * Replaces the explicit shared branches of an inventory item atomically.
 * Validates all branch IDs exist in the tenant schema before inserting.
 */
export const syncItemSharedBranches = async (
  schema,
  itemId,
  rawBranchIds = [],
  owningBranchId = null,
  transaction = null,
) => {
  if (!isSafeSchema(schema)) {
    const err = new Error("Invalid tenant schema");
    err.statusCode = 400;
    throw err;
  }

  const cleanIds = parseBranchIdList(rawBranchIds).filter(
    (bid) => Number(bid) !== Number(owningBranchId),
  );
  const txOpts = transaction ? { transaction } : {};

  if (cleanIds.length > 0) {
    const foundBranches = await sequelize.query(
      `SELECT id FROM "${schema}".branches WHERE id IN (:branchIds)`,
      {
        replacements: { branchIds: cleanIds },
        type: QueryTypes.SELECT,
        ...txOpts,
      },
    );
    if (foundBranches.length !== cleanIds.length) {
      const err = new Error("One or more selected shared branches do not exist.");
      err.statusCode = 400;
      throw err;
    }
  }

  await sequelize.query(
    `DELETE FROM "${schema}".inventory_item_branches WHERE inventory_item_id = :itemId`,
    {
      replacements: { itemId: Number(itemId) },
      ...txOpts,
    },
  );

  if (cleanIds.length > 0) {
    const replacements = { itemId: Number(itemId) };
    const valuesSql = cleanIds
      .map((bid, idx) => {
        replacements[`b${idx}`] = bid;
        return `(:itemId, :b${idx}, NOW())`;
      })
      .join(", ");

    await sequelize.query(
      `
      INSERT INTO "${schema}".inventory_item_branches (inventory_item_id, branch_id, created_at)
      VALUES ${valuesSql}
      ON CONFLICT (inventory_item_id, branch_id) DO NOTHING
      `,
      {
        replacements,
        ...txOpts,
      },
    );
  }

  return cleanIds;
};
