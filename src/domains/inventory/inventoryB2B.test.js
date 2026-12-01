import test from "node:test";
import assert from "node:assert/strict";
import {
  sanitizeCsvCell,
  serializeInventoryCsv,
  buildB2BInvoiceItems,
  importInventory,
} from "./inventoryB2B.controller.js";
import { importInventoryBody } from "../../validations/inventory.schemas.js";

const mockRes = () => ({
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
});

test("sanitizeCsvCell neutralizes Excel formula injection prefixes", () => {
  assert.equal(sanitizeCsvCell("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0");
  assert.equal(sanitizeCsvCell("+123"), "'+123");
  assert.equal(sanitizeCsvCell("@SUM(A1)"), "'@SUM(A1)");
  assert.equal(sanitizeCsvCell('Silk, "Royal"'), '"Silk, ""Royal"""');
});

test("serializeInventoryCsv includes UTF-8 BOM and headers", () => {
  const csv = serializeInventoryCsv([
    {
      item_name: "Italian Silk",
      fabric_type: "Silk",
      length_m: 20,
      cost_per_meter: 5,
      price_per_meter: 12,
      sku: "SI-PLA-BLK-1234",
    },
  ]);
  assert.equal(csv.startsWith("\uFEFFitem_name,"), true);
  assert.ok(csv.includes("Italian Silk"));
  assert.ok(csv.includes("SI-PLA-BLK-1234"));
});

test("buildB2BInvoiceItems maps invoice unit price to buyer cost_per_meter and never exposes seller cost", () => {
  const invMap = new Map([
    [
      42,
      {
        id: 42,
        item_name: "Royal Silk",
        fabric_type: "Silk",
        pattern: "Floral",
        color: "Gold",
        sku: "SI-FLO-GOL-9A2B",
        cost_per_meter: 3.111, // seller confidential cost — MUST NOT appear!
      },
    ],
  ]);

  const b2b = buildB2BInvoiceItems(
    [
      {
        inventory_item_id: 42,
        item_name: "Royal Silk",
        meters: 10,
        quantity: 2,
        price_per_meter: 8.5,
        total_price: 170,
      },
    ],
    invMap,
  );

  assert.equal(b2b.length, 1);
  assert.equal(b2b[0].length_m, 20);
  assert.equal(b2b[0].cost_per_meter, 8.5); // billed invoice unit price!
  assert.equal(b2b[0].price_per_meter, 0); // buyer sets retail price
  assert.equal(b2b[0].sku, "SI-FLO-GOL-9A2B");
  assert.notEqual(b2b[0].cost_per_meter, 3.111);
});

test("importInventoryBody enforces valid batch bounds", () => {
  const ok = importInventoryBody.safeParse({
    merge_by_sku: true,
    items: [
      {
        fabric_type: "Silk",
        item_name: "Royal Silk",
        length_m: 20,
        cost_per_meter: 8.5,
        price_per_meter: 14,
      },
    ],
  });
  assert.equal(ok.success, true);

  const bad = importInventoryBody.safeParse({ items: [] });
  assert.equal(bad.success, false);
});

test("importInventory blocks non-owner from importing into another branch", async () => {
  const req = {
    tenant: { db_schema: "tenant_test", slug: "test" },
    user: { id: 2, role: "sales_man", branch_id: 1 },
    body: {
      branch_id: 2,
      items: [{ fabric_type: "Silk", length_m: 10, price_per_meter: 12 }],
    },
  };
  const res = mockRes();
  await importInventory(req, res);
  assert.equal(res.statusCode, 403);
});
