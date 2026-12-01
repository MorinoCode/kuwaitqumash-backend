import { QueryTypes } from "sequelize";
import sequelize from "../../config/database.js";
import Customer from "./customer.model.js";
import { normalizeToLatinDigits } from "../../utils/normalizeNumbers.js";
import {
  canonicalizePhoneKey,
  isValidPhoneFormat,
} from "../../utils/phone.utils.js";
import logger from "../../utils/logger.js";
import {
  isSafeSchema,
  parseTagIdList,
  resolveOrCreateInlineTags,
  MAX_TAGS_PER_CUSTOMER,
} from "./customer-tags.controller.js";

const TAG_ASSIGN_BATCH_SIZE = 500;

const resolveTargetBranchId = (req, requestedBranchId) => {
  if (req.user.role === "store_owner") {
    const parsed = requestedBranchId
      ? Number.parseInt(requestedBranchId, 10)
      : null;
    if (Number.isInteger(parsed) && parsed > 0) return parsed;
    return req.user.branch_id || null;
  }
  return req.user.branch_id;
};

const loadExistingPhonesMap = async (schema, branchId, transaction = null) => {
  const hasBranch = Number.isInteger(branchId) && branchId > 0;
  const rows = await sequelize.query(
    `
    SELECT id, full_name, phone
    FROM "${schema}".customers
    ${hasBranch ? "WHERE branch_id = :branchId" : ""}
    `,
    {
      replacements: hasBranch ? { branchId } : {},
      type: QueryTypes.SELECT,
      ...(transaction ? { transaction } : {}),
    },
  );

  const byKey = new Map();
  for (const row of rows) {
    const key = canonicalizePhoneKey(row.phone);
    if (key && !byKey.has(key)) {
      byKey.set(key, {
        id: Number(row.id),
        full_name: row.full_name,
        phone: row.phone,
      });
    }
  }
  return byKey;
};

const bulkAssignTags = async (schema, customerIds, tagIds, transaction) => {
  if (
    !Array.isArray(customerIds) ||
    customerIds.length === 0 ||
    !Array.isArray(tagIds) ||
    tagIds.length === 0
  ) {
    return;
  }

  const pairs = [];
  for (const customerId of customerIds) {
    for (const tagId of tagIds) {
      pairs.push([Number(customerId), Number(tagId)]);
    }
  }

  for (let i = 0; i < pairs.length; i += TAG_ASSIGN_BATCH_SIZE) {
    const slice = pairs.slice(i, i + TAG_ASSIGN_BATCH_SIZE);
    const replacements = {};
    const valuesSql = slice
      .map(([cid, tid], idx) => {
        replacements[`c${idx}`] = cid;
        replacements[`t${idx}`] = tid;
        return `(:c${idx}, :t${idx}, NOW())`;
      })
      .join(", ");

    await sequelize.query(
      `
      INSERT INTO "${schema}".customer_tag_assignments (customer_id, tag_id, created_at)
      VALUES ${valuesSql}
      ON CONFLICT (customer_id, tag_id) DO NOTHING
      `,
      {
        replacements,
        transaction,
      },
    );
  }
};

export const checkImportDuplicates = async (req, res) => {
  try {
    const schema = req.tenant.db_schema;
    if (!isSafeSchema(schema)) {
      return res.status(400).json({ message: "Invalid tenant schema" });
    }

    const phones = Array.isArray(req.body.phones) ? req.body.phones : [];
    if (phones.length === 0) {
      return res.json({ success: true, data: { duplicates: {} } });
    }

    const targetBranchId = resolveTargetBranchId(req, req.body.branch_id);
    const existingByKey = await loadExistingPhonesMap(schema, targetBranchId);

    const duplicates = {};
    for (const rawPhone of phones) {
      const key = canonicalizePhoneKey(rawPhone);
      if (key && existingByKey.has(key) && !duplicates[key]) {
        duplicates[key] = existingByKey.get(key);
      }
    }

    return res.json({
      success: true,
      data: { duplicates },
    });
  } catch (error) {
    logger.error("Check import duplicates error", {
      component: "customers",
      error: error?.message,
      stack: error?.stack,
      requestId: req.requestId,
    });
    return res
      .status(500)
      .json({ message: "Failed to check duplicate contacts." });
  }
};

export const importCustomers = async (req, res) => {
  try {
    const schema = req.tenant.db_schema;
    if (!isSafeSchema(schema)) {
      return res.status(400).json({ message: "Invalid tenant schema" });
    }

    const {
      contacts = [],
      branch_id,
      default_type = "Regular",
      tag_ids = [],
      new_tags = [],
      tag_existing_duplicates = false,
    } = req.body;

    const finalBranchId = resolveTargetBranchId(req, branch_id);

    const summary = await sequelize.transaction(async (transaction) => {
      // 1. Validate existing tag_ids and resolve/create inline new_tags atomically
      const requestedTagIds = parseTagIdList(tag_ids).slice(
        0,
        MAX_TAGS_PER_CUSTOMER,
      );
      if (requestedTagIds.length > 0) {
        const foundTags = await sequelize.query(
          `SELECT id FROM "${schema}".customer_tags WHERE id IN (:tagIds)`,
          {
            replacements: { tagIds: requestedTagIds },
            type: QueryTypes.SELECT,
            transaction,
          },
        );
        if (foundTags.length !== requestedTagIds.length) {
          const err = new Error(
            "One or more selected customer tags do not exist.",
          );
          err.statusCode = 400;
          throw err;
        }
      }

      const inlineTagIds = await resolveOrCreateInlineTags(
        schema,
        new_tags,
        req.user.id,
        transaction,
      );
      const finalTagIds = [
        ...new Set([...requestedTagIds, ...inlineTagIds]),
      ].slice(0, MAX_TAGS_PER_CUSTOMER);

      // 2. Load existing phones once for O(1) duplicate detection
      const existingByKey = await loadExistingPhonesMap(
        schema,
        finalBranchId,
        transaction,
      );

      const seenInBatch = new Set();
      const toInsert = [];
      const existingCustomerIdsToTag = new Set();
      let skippedDuplicates = 0;
      let invalidCount = 0;

      for (const raw of contacts) {
        const fullName = String(raw?.full_name || "")
          .trim()
          .slice(0, 255);
        const rawPhone = normalizeToLatinDigits(String(raw?.phone || ""))
          .trim()
          .slice(0, 50);
        const canonicalKey = canonicalizePhoneKey(rawPhone);

        if (!fullName || !canonicalKey || !isValidPhoneFormat(rawPhone)) {
          invalidCount += 1;
          continue;
        }

        if (seenInBatch.has(canonicalKey)) {
          skippedDuplicates += 1;
          continue;
        }
        seenInBatch.add(canonicalKey);

        if (existingByKey.has(canonicalKey)) {
          skippedDuplicates += 1;
          if (tag_existing_duplicates && finalTagIds.length > 0) {
            existingCustomerIdsToTag.add(existingByKey.get(canonicalKey).id);
          }
          continue;
        }

        const address = raw?.address
          ? String(raw.address).trim().slice(0, 500) || null
          : null;
        const notes = raw?.notes
          ? String(raw.notes).trim().slice(0, 2000) || null
          : null;
        const email = raw?.email
          ? String(raw.email).trim().toLowerCase().slice(0, 255) || null
          : null;

        toInsert.push({
          full_name: fullName,
          phone: rawPhone,
          email,
          gender: raw?.gender === "F" ? "F" : "M",
          address,
          type: ["Regular", "VIP", "Wholesaler"].includes(raw?.type)
            ? raw.type
            : default_type,
          notes,
          branch_id: finalBranchId,
          created_by: req.user.id,
        });
      }

      // 3. Single bulkCreate for all new customers
      let createdCustomers = [];
      if (toInsert.length > 0) {
        createdCustomers = await Customer.schema(schema).bulkCreate(toInsert, {
          returning: true,
          transaction,
        });
      }

      // 4. Single batch tag assignment for created + optionally duplicate customers
      const allCustomerIdsToTag = [
        ...createdCustomers.map((c) => Number(c.id)),
        ...existingCustomerIdsToTag,
      ];
      if (allCustomerIdsToTag.length > 0 && finalTagIds.length > 0) {
        await bulkAssignTags(schema, allCustomerIdsToTag, finalTagIds, transaction);
      }

      return {
        imported_count: createdCustomers.length,
        skipped_duplicates: skippedDuplicates,
        tagged_duplicates: existingCustomerIdsToTag.size,
        invalid_count: invalidCount,
      };
    });

    return res.status(201).json({
      success: true,
      message: "Contacts imported successfully",
      data: summary,
    });
  } catch (error) {
    if (error?.statusCode === 400) {
      return res.status(400).json({ message: error.message });
    }
    logger.error("Import customers error", {
      component: "customers",
      error: error?.message,
      stack: error?.stack,
      requestId: req.requestId,
    });
    return res
      .status(500)
      .json({ message: "Failed to import customers. Please try again." });
  }
};
