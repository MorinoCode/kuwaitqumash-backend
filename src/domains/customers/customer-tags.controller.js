import { QueryTypes } from "sequelize";
import sequelize from "../../config/database.js";
import CustomerTag from "./customer-tag.model.js";
import logger from "../../utils/logger.js";

export const MAX_TAGS_PER_TENANT = 100;
export const MAX_TAGS_PER_CUSTOMER = 15;
export const DEFAULT_TAG_COLOR = "#0ea5e9";

const SCHEMA_REGEX = /^[a-zA-Z0-9_]+$/;

export const normalizeTagName = (raw = "") =>
  String(raw)
    .trim()
    .replace(/\s+/g, " ")
    .replace(/ي/g, "ی")
    .replace(/ك/g, "ک")
    .toLowerCase();

export const isSafeSchema = (schema) =>
  typeof schema === "string" && SCHEMA_REGEX.test(schema);

export const parseTagIdList = (input) => {
  if (!input) return [];
  const rawList = Array.isArray(input)
    ? input
    : String(input)
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);

  const unique = new Set();
  for (const item of rawList) {
    const parsed = Number.parseInt(item, 10);
    if (Number.isInteger(parsed) && parsed > 0) {
      unique.add(parsed);
    }
  }
  return [...unique];
};

/**
 * Batch-attaches `{ id, name, color }[]` tags onto an array of customer records
 * using a single indexed SQL query (zero N+1 queries).
 */
export const attachTagsToCustomers = async (schema, customers = []) => {
  if (!Array.isArray(customers) || customers.length === 0) return [];
  if (!isSafeSchema(schema)) {
    return customers.map((c) => {
      const plain = typeof c?.toJSON === "function" ? c.toJSON() : { ...c };
      return { ...plain, tags: [] };
    });
  }

  const plainCustomers = customers.map((c) =>
    typeof c?.toJSON === "function" ? c.toJSON() : { ...c },
  );
  const customerIds = plainCustomers
    .map((c) => Number(c.id))
    .filter((id) => Number.isInteger(id) && id > 0);

  if (customerIds.length === 0) {
    return plainCustomers.map((c) => ({ ...c, tags: [] }));
  }

  let rows = [];
  try {
    rows = await sequelize.query(
      `
      SELECT cta.customer_id, t.id, t.name, t.color
      FROM "${schema}".customer_tag_assignments cta
      INNER JOIN "${schema}".customer_tags t ON t.id = cta.tag_id
      WHERE cta.customer_id IN (:customerIds)
      ORDER BY t.name ASC
      `,
      {
        replacements: { customerIds },
        type: QueryTypes.SELECT,
      },
    );
  } catch (error) {
    if (error?.original?.code === "42P01" || error?.parent?.code === "42P01") {
      logger.warn(
        "Customer tag tables missing in tenant schema; returning empty tags until db:migrate runs",
        { component: "customers", schema },
      );
      return plainCustomers.map((c) => ({ ...c, tags: [] }));
    }
    throw error;
  }

  const tagsByCustomer = new Map();
  for (const row of rows) {
    const cid = Number(row.customer_id);
    if (!tagsByCustomer.has(cid)) tagsByCustomer.set(cid, []);
    tagsByCustomer.get(cid).push({
      id: Number(row.id),
      name: row.name,
      color: row.color,
    });
  }

  return plainCustomers.map((c) => ({
    ...c,
    tags: tagsByCustomer.get(Number(c.id)) || [],
  }));
};

/**
 * Finds or creates inline tags inside a transaction so a user who types a tag
 * name inside the customer form and clicks "Save Customer" directly never loses it.
 */
export const resolveOrCreateInlineTags = async (
  schema,
  newTags = [],
  createdBy = null,
  transaction = null,
) => {
  if (!Array.isArray(newTags) || newTags.length === 0) return [];
  if (!isSafeSchema(schema)) {
    const err = new Error("Invalid tenant schema");
    err.statusCode = 400;
    throw err;
  }

  const txOpts = transaction ? { transaction } : {};
  const resolvedIds = [];

  for (const raw of newTags) {
    const cleanName = String(raw?.name || "")
      .trim()
      .replace(/\s+/g, " ");
    const normalizedName = normalizeTagName(cleanName);
    if (!normalizedName) continue;

    const existing = await CustomerTag.schema(schema).findOne({
      where: { normalized_name: normalizedName },
      ...txOpts,
    });
    if (existing) {
      resolvedIds.push(Number(existing.id));
      continue;
    }

    const total = await CustomerTag.schema(schema).count(txOpts);
    if (total >= MAX_TAGS_PER_TENANT) {
      const err = new Error(
        `Maximum limit of ${MAX_TAGS_PER_TENANT} tags reached.`,
      );
      err.statusCode = 400;
      throw err;
    }

    const color = /^#[0-9A-Fa-f]{6}$/.test(raw?.color || "")
      ? raw.color
      : DEFAULT_TAG_COLOR;

    const created = await CustomerTag.schema(schema).create(
      {
        name: cleanName.slice(0, 40),
        normalized_name: normalizedName,
        color,
        created_by: createdBy,
      },
      txOpts,
    );
    resolvedIds.push(Number(created.id));
  }

  return resolvedIds;
};

/**
 * Replaces the assigned tags of a customer inside an optional transaction.
 * Rejects unknown tag IDs with an HTTP 400 error so cross-tenant or stale IDs never cause 500s.
 */
export const syncCustomerTags = async (
  schema,
  customerId,
  rawTagIds = [],
  transaction = null,
) => {
  if (!isSafeSchema(schema)) {
    const err = new Error("Invalid tenant schema");
    err.statusCode = 400;
    throw err;
  }

  const uniqueIds = parseTagIdList(rawTagIds).slice(0, MAX_TAGS_PER_CUSTOMER);
  const queryOpts = transaction ? { transaction } : {};

  let validTags = [];
  if (uniqueIds.length > 0) {
    validTags = await sequelize.query(
      `
      SELECT id, name, color
      FROM "${schema}".customer_tags
      WHERE id IN (:tagIds)
      ORDER BY name ASC
      `,
      {
        replacements: { tagIds: uniqueIds },
        type: QueryTypes.SELECT,
        ...queryOpts,
      },
    );

    if (validTags.length !== uniqueIds.length) {
      const err = new Error("One or more selected customer tags do not exist.");
      err.statusCode = 400;
      throw err;
    }
  }

  await sequelize.query(
    `
    DELETE FROM "${schema}".customer_tag_assignments
    WHERE customer_id = :customerId
    `,
    {
      replacements: { customerId },
      ...queryOpts,
    },
  );

  if (validTags.length > 0) {
    const placeholders = validTags
      .map((_, idx) => `(:customerId, :tagId${idx}, NOW())`)
      .join(", ");
    const replacements = { customerId };
    validTags.forEach((tag, idx) => {
      replacements[`tagId${idx}`] = Number(tag.id);
    });

    await sequelize.query(
      `
      INSERT INTO "${schema}".customer_tag_assignments (customer_id, tag_id, created_at)
      VALUES ${placeholders}
      ON CONFLICT (customer_id, tag_id) DO NOTHING
      `,
      {
        replacements,
        ...queryOpts,
      },
    );
  }

  return validTags.map((t) => ({
    id: Number(t.id),
    name: t.name,
    color: t.color,
  }));
};

export const getCustomerTags = async (req, res) => {
  try {
    const schema = req.tenant.db_schema;
    if (!isSafeSchema(schema)) {
      return res.status(400).json({ message: "Invalid tenant schema" });
    }

    const isOwner = req.user.role === "store_owner";
    const parsedBranchId = isOwner
      ? req.query.branch_id
        ? Number.parseInt(req.query.branch_id, 10)
        : null
      : req.user.branch_id;

    const hasBranchFilter =
      Number.isInteger(parsedBranchId) && parsedBranchId > 0;

    const rows = await sequelize.query(
      `
      SELECT
        t.id,
        t.name,
        t.color,
        t.created_at,
        COUNT(c.id)::int AS customer_count
      FROM "${schema}".customer_tags t
      LEFT JOIN "${schema}".customer_tag_assignments cta ON cta.tag_id = t.id
      LEFT JOIN "${schema}".customers c
        ON c.id = cta.customer_id
        ${hasBranchFilter ? "AND c.branch_id = :branchId" : ""}
      GROUP BY t.id, t.name, t.color, t.created_at
      ORDER BY t.name ASC
      `,
      {
        replacements: hasBranchFilter ? { branchId: parsedBranchId } : {},
        type: QueryTypes.SELECT,
      },
    );

    return res.json({
      success: true,
      data: rows.map((r) => ({
        id: Number(r.id),
        name: r.name,
        color: r.color,
        customer_count: Number(r.customer_count || 0),
        created_at: r.created_at,
      })),
    });
  } catch (error) {
    logger.error("Get customer tags error", {
      component: "customers",
      error: error?.message,
      stack: error?.stack,
      requestId: req.requestId,
    });
    return res
      .status(500)
      .json({ message: "Failed to load customer tags. Please try again." });
  }
};

export const createCustomerTag = async (req, res) => {
  try {
    const schema = req.tenant.db_schema;
    if (!isSafeSchema(schema)) {
      return res.status(400).json({ message: "Invalid tenant schema" });
    }

    const name = String(req.body.name || "")
      .trim()
      .replace(/\s+/g, " ");
    const normalizedName = normalizeTagName(name);
    const color = req.body.color || DEFAULT_TAG_COLOR;

    if (!normalizedName) {
      return res.status(400).json({ message: "Tag name is required." });
    }

    const existingCount = await CustomerTag.schema(schema).count();
    if (existingCount >= MAX_TAGS_PER_TENANT) {
      return res.status(400).json({
        message: `Maximum limit of ${MAX_TAGS_PER_TENANT} tags reached.`,
      });
    }

    const existing = await CustomerTag.schema(schema).findOne({
      where: { normalized_name: normalizedName },
    });
    if (existing) {
      return res
        .status(409)
        .json({ message: "A tag with this name already exists." });
    }

    const tag = await CustomerTag.schema(schema).create({
      name,
      normalized_name: normalizedName,
      color,
      created_by: req.user.id,
    });

    return res.status(201).json({
      success: true,
      message: "Customer tag created successfully",
      data: {
        id: tag.id,
        name: tag.name,
        color: tag.color,
        customer_count: 0,
        created_at: tag.created_at || tag.createdAt,
      },
    });
  } catch (error) {
    if (
      error?.name === "SequelizeUniqueConstraintError" ||
      error?.original?.code === "23505"
    ) {
      return res
        .status(409)
        .json({ message: "A tag with this name already exists." });
    }
    logger.error("Create customer tag error", {
      component: "customers",
      error: error?.message,
      stack: error?.stack,
      requestId: req.requestId,
    });
    return res
      .status(500)
      .json({ message: "Failed to create customer tag. Please try again." });
  }
};

export const updateCustomerTag = async (req, res) => {
  try {
    const schema = req.tenant.db_schema;
    if (!isSafeSchema(schema)) {
      return res.status(400).json({ message: "Invalid tenant schema" });
    }

    const tagId = Number.parseInt(req.params.tagId, 10);
    if (!Number.isInteger(tagId) || tagId <= 0) {
      return res.status(400).json({ message: "Invalid tag ID." });
    }

    const tag = await CustomerTag.schema(schema).findByPk(tagId);
    if (!tag) {
      return res.status(404).json({ message: "Customer tag not found." });
    }

    const updates = {};
    if (req.body.name !== undefined) {
      const cleanName = String(req.body.name || "")
        .trim()
        .replace(/\s+/g, " ");
      const normalizedName = normalizeTagName(cleanName);
      if (!normalizedName) {
        return res.status(400).json({ message: "Tag name is required." });
      }
      if (normalizedName !== tag.normalized_name) {
        const duplicate = await CustomerTag.schema(schema).findOne({
          where: { normalized_name: normalizedName },
        });
        if (duplicate && duplicate.id !== tag.id) {
          return res
            .status(409)
            .json({ message: "A tag with this name already exists." });
        }
      }
      updates.name = cleanName;
      updates.normalized_name = normalizedName;
    }

    if (req.body.color !== undefined) {
      updates.color = req.body.color;
    }

    await tag.update(updates);

    return res.json({
      success: true,
      message: "Customer tag updated successfully",
      data: {
        id: tag.id,
        name: tag.name,
        color: tag.color,
        created_at: tag.created_at || tag.createdAt,
      },
    });
  } catch (error) {
    if (
      error?.name === "SequelizeUniqueConstraintError" ||
      error?.original?.code === "23505"
    ) {
      return res
        .status(409)
        .json({ message: "A tag with this name already exists." });
    }
    logger.error("Update customer tag error", {
      component: "customers",
      error: error?.message,
      stack: error?.stack,
      requestId: req.requestId,
    });
    return res
      .status(500)
      .json({ message: "Failed to update customer tag. Please try again." });
  }
};

export const deleteCustomerTag = async (req, res) => {
  try {
    const schema = req.tenant.db_schema;
    if (!isSafeSchema(schema)) {
      return res.status(400).json({ message: "Invalid tenant schema" });
    }

    const tagId = Number.parseInt(req.params.tagId, 10);
    if (!Number.isInteger(tagId) || tagId <= 0) {
      return res.status(400).json({ message: "Invalid tag ID." });
    }

    const tag = await CustomerTag.schema(schema).findByPk(tagId);
    if (!tag) {
      return res.status(404).json({ message: "Customer tag not found." });
    }

    await sequelize.transaction(async (transaction) => {
      await sequelize.query(
        `DELETE FROM "${schema}".customer_tag_assignments WHERE tag_id = :tagId`,
        { replacements: { tagId }, transaction },
      );
      await tag.destroy({ transaction });
    });

    return res.json({
      success: true,
      message: "Customer tag deleted successfully",
    });
  } catch (error) {
    logger.error("Delete customer tag error", {
      component: "customers",
      error: error?.message,
      stack: error?.stack,
      requestId: req.requestId,
    });
    return res
      .status(500)
      .json({ message: "Failed to delete customer tag. Please try again." });
  }
};
