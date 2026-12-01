import test from "node:test";
import assert from "node:assert/strict";
import {
  generateTransferNumber,
  mergeTransferItemsInput,
  buildItemSnapshot,
  createTransfer,
} from "./stockTransfer.controller.js";
import { createTransferBody } from "../../validations/inventory.schemas.js";

const mockRes = () => {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
};

test("generateTransferNumber produces TR-YYYYMMDD-XXXX format", () => {
  const num = generateTransferNumber();
  assert.match(num, /^TR-\d{8}-[0-9A-F]{4}$/);
});

test("mergeTransferItemsInput consolidates duplicate item IDs and sorts ascending", () => {
  const merged = mergeTransferItemsInput([
    { inventory_item_id: 9, meters: 3.5 },
    { inventory_item_id: 2, meters: 4 },
    { inventory_item_id: 9, meters: 1.5 },
    { inventory_item_id: -1, meters: 2 },
  ]);
  assert.deepEqual(merged, [
    { inventory_item_id: 2, meters: 4 },
    { inventory_item_id: 9, meters: 5 },
  ]);
});

test("buildItemSnapshot preserves fabric identity, SKU, and pricing cleanly", () => {
  const snap = buildItemSnapshot({
    item_name: "Italian Silk",
    fabric_type: "Silk",
    pattern: "Floral",
    color: "Black",
    unit: "roll",
    roll_length_m: 30,
    cost_per_meter: "5.25",
    price_per_meter: "12.50",
    sku: "SI-FLO-BLA-4K9M",
    barcode: "2001234567893",
  });
  assert.equal(snap.fabric_type, "Silk");
  assert.equal(snap.unit, "roll");
  assert.equal(snap.cost_per_meter, 5.25);
  assert.equal(snap.sku, "SI-FLO-BLA-4K9M");
});

test("createTransferBody validates transfer payload strictly", () => {
  const ok = createTransferBody.safeParse({
    to_branch_id: 2,
    items: [{ inventory_item_id: 10, meters: 5.5 }],
    notes: "Urgent order",
  });
  assert.equal(ok.success, true);

  const empty = createTransferBody.safeParse({
    to_branch_id: 2,
    items: [],
  });
  assert.equal(empty.success, false);
});

test("createTransfer blocks non-owner from transferring out of another branch", async () => {
  const req = {
    tenant: { db_schema: "tenant_test", slug: "test" },
    user: { id: 5, role: "sales_man", branch_id: 1 },
    body: {
      from_branch_id: 2,
      to_branch_id: 3,
      items: [{ inventory_item_id: 10, meters: 5 }],
    },
  };
  const res = mockRes();
  await createTransfer(req, res);
  assert.equal(res.statusCode, 403);
});

test("createTransfer rejects transferring to the exact same branch", async () => {
  const req = {
    tenant: { db_schema: "tenant_test", slug: "test" },
    user: { id: 5, role: "sales_man", branch_id: 2 },
    body: {
      to_branch_id: 2,
      items: [{ inventory_item_id: 10, meters: 5 }],
    },
  };
  const res = mockRes();
  await createTransfer(req, res);
  assert.equal(res.statusCode, 400);
});
