import test from "node:test";
import assert from "node:assert/strict";
import sequelize from "../../config/database.js";
import Customer from "./customer.model.js";
import { canonicalizePhoneKey } from "../../utils/phone.utils.js";
import {
  checkImportDuplicates,
  importCustomers,
} from "./customer-import.controller.js";
import {
  checkImportDuplicatesBody,
  importCustomersBody,
} from "../../validations/customer.schemas.js";

const mockRes = () => {
  const state = { statusCode: 200, body: null };
  return {
    state,
    status(code) {
      state.statusCode = code;
      return this;
    },
    json(payload) {
      state.body = payload;
      return this;
    },
  };
};

test("canonicalizePhoneKey unifies Kuwait local, +965, 00965, and Arabic-Indic formats", () => {
  assert.equal(canonicalizePhoneKey("99887766"), "96599887766");
  assert.equal(canonicalizePhoneKey("+965 9988-7766"), "96599887766");
  assert.equal(canonicalizePhoneKey("00965 9988 7766"), "96599887766");
  assert.equal(canonicalizePhoneKey("٩٩٨٨٧٧٦٦"), "96599887766");
  assert.equal(canonicalizePhoneKey("+971 50 123 4567"), "971501234567");
});

test("importCustomersBody validates contact batch bounds and strict schema", () => {
  assert.equal(importCustomersBody.safeParse({ contacts: [] }).success, false);
  assert.equal(
    importCustomersBody.safeParse({
      contacts: Array.from({ length: 501 }, (_, i) => ({
        full_name: `C${i}`,
        phone: `9900${String(i).padStart(4, "0")}`,
      })),
    }).success,
    false,
  );
  const parsed = importCustomersBody.parse({
    contacts: [{ full_name: "Ali", phone: "+965 99887766" }],
    tag_existing_duplicates: true,
  });
  assert.equal(parsed.default_type, "Regular");
  assert.equal(parsed.tag_existing_duplicates, true);
  assert.equal(
    checkImportDuplicatesBody.safeParse({ phones: ["99887766"] }).success,
    true,
  );
});

test("checkImportDuplicates matches existing customers using canonical Kuwait phone keys", async (t) => {
  const origQuery = sequelize.query;
  sequelize.query = async () => [
    { id: 12, full_name: "Ahmad Existing", phone: "99887766" },
  ];
  t.after(() => {
    sequelize.query = origQuery;
  });

  const res = mockRes();
  await checkImportDuplicates(
    {
      tenant: { db_schema: "tenant_test" },
      user: { id: 1, role: "store_owner", branch_id: 1 },
      body: { phones: ["+965 9988-7766", "55443322"] },
    },
    res,
  );

  assert.equal(res.state.statusCode, 200);
  assert.equal(res.state.body.data.duplicates["96599887766"].id, 12);
  assert.equal(res.state.body.data.duplicates["96555443322"], undefined);
});

test("importCustomers bulk-inserts new contacts, skips duplicates, and optionally tags duplicates", async (t) => {
  const origQuery = sequelize.query;
  const origTx = sequelize.transaction;
  const origSchema = Customer.schema;

  const queries = [];
  let bulkInserted = null;

  sequelize.transaction = async (fn) => fn({});
  sequelize.query = async (sql, opts) => {
    queries.push({ sql, opts });
    if (/FROM "tenant_test"\.customer_tags/i.test(sql)) {
      return [{ id: 7 }];
    }
    if (/FROM "tenant_test"\.customers/i.test(sql)) {
      return [{ id: 100, full_name: "Existing", phone: "99887766" }];
    }
    return [];
  };
  Customer.schema = () => ({
    bulkCreate: async (rows) => {
      bulkInserted = rows;
      return rows.map((r, idx) => ({ id: 200 + idx, ...r }));
    },
  });

  t.after(() => {
    sequelize.query = origQuery;
    sequelize.transaction = origTx;
    Customer.schema = origSchema;
  });

  const res = mockRes();
  await importCustomers(
    {
      tenant: { db_schema: "tenant_test" },
      user: { id: 3, role: "sales_man", branch_id: 2 },
      body: {
        branch_id: 99, // salesman must be locked to their own branch_id (2)
        default_type: "VIP",
        tag_ids: [7],
        tag_existing_duplicates: true,
        contacts: [
          {
            full_name: "New Tailor",
            phone: "+965 55443322",
            notes: "Other phones: 22334455",
          },
          { full_name: "Intra Duplicate", phone: "55443322" },
          { full_name: "DB Duplicate", phone: "+965 9988-7766" },
          { full_name: "Bad Phone", phone: "123" },
        ],
      },
    },
    res,
  );

  assert.equal(res.state.statusCode, 201);
  assert.deepEqual(res.state.body.data, {
    imported_count: 1,
    skipped_duplicates: 2,
    tagged_duplicates: 1,
    invalid_count: 1,
  });
  assert.equal(bulkInserted.length, 1);
  assert.equal(bulkInserted[0].branch_id, 2); // RBAC branch isolation enforced!
  assert.equal(bulkInserted[0].type, "VIP");
  assert.equal(bulkInserted[0].notes, "Other phones: 22334455");

  // Verify single batch INSERT into customer_tag_assignments tagged BOTH new (200) and existing duplicate (100)
  const tagInsert = queries.find((q) =>
    /INSERT INTO "tenant_test"\.customer_tag_assignments/i.test(q.sql),
  );
  assert.ok(tagInsert, "expected batch tag insert query");
  const taggedCustomerIds = Object.entries(tagInsert.opts.replacements)
    .filter(([k]) => k.startsWith("c"))
    .map(([, v]) => v);
  assert.deepEqual(taggedCustomerIds.sort((a, b) => a - b), [100, 200]);
});
