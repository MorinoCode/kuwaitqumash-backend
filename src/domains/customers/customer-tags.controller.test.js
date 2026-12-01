import test from "node:test";
import assert from "node:assert/strict";
import sequelize from "../../config/database.js";
import CustomerTag from "./customer-tag.model.js";
import {
  normalizeTagName,
  parseTagIdList,
  attachTagsToCustomers,
  syncCustomerTags,
  createCustomerTag,
  MAX_TAGS_PER_TENANT,
} from "./customer-tags.controller.js";
import {
  createCustomerTagBody,
  updateCustomerTagBody,
  createCustomerBody,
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

test("normalizeTagName collapses whitespace, lowercases, and unifies Arabic/Persian yeh/kaf", () => {
  assert.equal(normalizeTagName("  خياط   كبير "), normalizeTagName("خیاط کبیر"));
  assert.equal(normalizeTagName("  VIP   Tailor "), "vip tailor");
});

test("parseTagIdList deduplicates and filters invalid IDs", () => {
  assert.deepEqual(parseTagIdList("1, 2, abc, -4, 0, 2, 5"), [1, 2, 5]);
  assert.deepEqual(parseTagIdList([3, "3", 8, null]), [3, 8]);
  assert.deepEqual(parseTagIdList(null), []);
});

test("createCustomerTagBody validates hex colors and rejects control chars", () => {
  const valid = createCustomerTagBody.parse({ name: "  خیاط  " });
  assert.equal(valid.name, "خیاط");
  assert.equal(valid.color, "#0ea5e9");

  assert.equal(
    createCustomerTagBody.safeParse({ name: "Bad", color: "red" }).success,
    false,
  );
  assert.equal(
    createCustomerTagBody.safeParse({ name: "Bad\u0000Tag", color: "#112233" })
      .success,
    false,
  );
  assert.equal(updateCustomerTagBody.safeParse({}).success, false);
  assert.equal(
    createCustomerBody.safeParse({
      full_name: "Ali",
      phone: "99887766",
      tag_ids: Array.from({ length: 16 }, (_, i) => i + 1),
    }).success,
    false,
  );
});

test("attachTagsToCustomers attaches tags in a single batch query without N+1", async (t) => {
  const origQuery = sequelize.query;
  let queryCount = 0;
  sequelize.query = async () => {
    queryCount += 1;
    return [
      { customer_id: 1, id: 10, name: "خیاط", color: "#10b981" },
      { customer_id: 1, id: 11, name: "ابریشم", color: "#f59e0b" },
    ];
  };
  t.after(() => {
    sequelize.query = origQuery;
  });

  const enriched = await attachTagsToCustomers("tenant_test", [
    { id: 1, full_name: "Ahmad" },
    { id: 2, full_name: "Sara" },
  ]);

  assert.equal(queryCount, 1);
  assert.equal(enriched[0].tags.length, 2);
  assert.equal(enriched[0].tags[0].name, "خیاط");
  assert.deepEqual(enriched[1].tags, []);
});

test("syncCustomerTags rejects unknown tag IDs with statusCode 400", async (t) => {
  const origQuery = sequelize.query;
  sequelize.query = async () => [{ id: 1, name: "VIP", color: "#0ea5e9" }];
  t.after(() => {
    sequelize.query = origQuery;
  });

  await assert.rejects(
    () => syncCustomerTags("tenant_test", 42, [1, 999]),
    (err) => err.statusCode === 400,
  );
});

test("createCustomerTag enforces MAX_TAGS_PER_TENANT and rejects duplicates with 409", async (t) => {
  const origSchema = CustomerTag.schema;
  let countVal = MAX_TAGS_PER_TENANT;
  let existingRow = null;

  CustomerTag.schema = () => ({
    count: async () => countVal,
    findOne: async () => existingRow,
    create: async (data) => ({ id: 5, ...data, created_at: new Date() }),
  });
  t.after(() => {
    CustomerTag.schema = origSchema;
  });

  // 1. Over tenant limit -> 400
  const resLimit = mockRes();
  await createCustomerTag(
    {
      tenant: { db_schema: "tenant_test" },
      user: { id: 1 },
      body: { name: "Tailor", color: "#0ea5e9" },
    },
    resLimit,
  );
  assert.equal(resLimit.state.statusCode, 400);

  // 2. Duplicate normalized name -> 409
  countVal = 2;
  existingRow = { id: 1, name: "خياط" };
  const resDup = mockRes();
  await createCustomerTag(
    {
      tenant: { db_schema: "tenant_test" },
      user: { id: 1 },
      body: { name: "خیاط", color: "#0ea5e9" },
    },
    resDup,
  );
  assert.equal(resDup.state.statusCode, 409);

  // 3. Valid creation -> 201
  existingRow = null;
  const resOk = mockRes();
  await createCustomerTag(
    {
      tenant: { db_schema: "tenant_test" },
      user: { id: 1 },
      body: { name: "طراح لباس", color: "#8b5cf6" },
    },
    resOk,
  );
  assert.equal(resOk.state.statusCode, 201);
  assert.equal(resOk.state.body.data.name, "طراح لباس");
  assert.equal(resOk.state.body.data.color, "#8b5cf6");
});
