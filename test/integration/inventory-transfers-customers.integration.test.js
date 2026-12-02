import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  createIntegrationTenant,
  loginAs,
  cleanupIntegrationTenant,
} from "./testTenantHelper.js";

describe("Integration: Multi-Branch Stock Transfers, B2B Import/Export, Barcode/SKU & Customer Tags/Import", () => {
  let ctx;
  let owner;
  let branch1Id;
  let branch2Id;
  let sourceItemId;
  let sourceBarcode;
  let sourceSku;

  before(async () => {
    ctx = await createIntegrationTenant("invb2b");
    owner = await loginAs(
      ctx.slug,
      ctx.ownerCredentials.username,
      ctx.ownerCredentials.password,
    );

    const branchesRes = await owner.get("/api/manage/branches");
    branch1Id = branchesRes.body.data[0].id;

    const b2 = await owner.post("/api/manage/branches").send({
      name: "Hawalli Branch",
      location: "Tunisia St",
      phone: "99887766",
    });
    assert.equal(b2.status, 201);
    branch2Id = b2.body.data.id;

    const item = await owner.post("/api/inventory").send({
      branch_id: branch1Id,
      fabric_type: "Linen",
      item_name: "Italian White Linen",
      color: "White",
      length_m: 50,
      quantity: 1,
      cost_per_meter: 3,
      price_per_meter: 9,
    });
    assert.equal(item.status, 201);
    const data = item.body?.data || item.body;
    sourceItemId = data.id;
    sourceBarcode = data.barcode;
    sourceSku = data.sku;
  });

  after(async () => {
    await cleanupIntegrationTenant(ctx);
  });

  it("1. Barcode lookup resolves BOTH auto-generated EAN-13 barcode and SKU", async () => {
    assert.ok(sourceBarcode, "auto-generated barcode missing");
    assert.ok(sourceSku, "auto-generated SKU missing");

    const byBarcode = await owner.get(
      `/api/inventory/barcode/${encodeURIComponent(sourceBarcode)}`,
    );
    assert.equal(byBarcode.status, 200);
    assert.equal((byBarcode.body?.data || byBarcode.body).id, sourceItemId);

    const bySku = await owner.get(
      `/api/inventory/barcode/${encodeURIComponent(sourceSku)}`,
    );
    assert.equal(bySku.status, 200);
    assert.equal((bySku.body?.data || bySku.body).id, sourceItemId);
  });

  it("2. Stock Transfer dispatches from Branch 1, receives in Branch 2, and Cancel restores stock", async () => {
    // Transfer 15m from Branch 1 -> Branch 2
    const trRes = await owner.post("/api/inventory/transfers").send({
      from_branch_id: branch1Id,
      to_branch_id: branch2Id,
      notes: "Urgent showroom restock",
      items: [{ inventory_item_id: sourceItemId, meters: 15 }],
    });
    assert.equal(trRes.status, 201);
    const trId = trRes.body.data.id;

    // Source branch stock drops immediately: 50m -> 35m
    const srcAfterDispatch = await owner.get(`/api/inventory/${sourceItemId}`);
    assert.equal(parseFloat((srcAfterDispatch.body?.data || srcAfterDispatch.body).length_m), 35);

    // Receive transfer at Branch 2
    const recvRes = await owner.post(`/api/inventory/transfers/${trId}/receive`);
    assert.equal(recvRes.status, 200);
    assert.equal(recvRes.body.data.status, "received");

    const b2Inv = await owner.get(`/api/inventory?branch_id=${branch2Id}`);
    assert.equal(b2Inv.status, 200);
    const b2Items = b2Inv.body?.data || [];
    const receivedItem = b2Items.find((i) => i.sku === sourceSku || i.item_name === "Italian White Linen");
    assert.ok(receivedItem, "Branch 2 must have received the transferred fabric");
    assert.equal(parseFloat(receivedItem.length_m) * parseInt(receivedItem.quantity, 10), 15);

    // Dispatch another 10m and CANCEL -> Source stock restores 35m -> 25m -> 35m
    const tr2Res = await owner.post("/api/inventory/transfers").send({
      from_branch_id: branch1Id,
      to_branch_id: branch2Id,
      items: [{ inventory_item_id: sourceItemId, meters: 10 }],
    });
    assert.equal(tr2Res.status, 201);
    const tr2Id = tr2Res.body.data.id;

    const cancelRes = await owner.post(`/api/inventory/transfers/${tr2Id}/cancel`);
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.body.data.status, "cancelled");

    const srcAfterCancel = await owner.get(`/api/inventory/${sourceItemId}`);
    assert.equal(parseFloat((srcAfterCancel.body?.data || srcAfterCancel.body).length_m), 35);
  });

  it("3. B2B Inventory Export & Import creates items cleanly in destination branch", async () => {
    const expRes = await owner.get(`/api/inventory/export?branch_id=${branch1Id}`);
    assert.equal(expRes.status, 200);
    const exportedItems = expRes.body?.items || expRes.body?.data?.items || [];
    assert.ok(exportedItems.length >= 1);

    const impRes = await owner.post("/api/inventory/import").send({
      branch_id: branch2Id,
      merge_by_sku: false,
      items: [
        {
          fabric_type: "Wool",
          item_name: "B2B Supplier Wool",
          color: "Charcoal",
          length_m: 22,
          cost_per_meter: 6,
          price_per_meter: 14,
          sku: "B2B-WOOL-9001",
        },
      ],
    });
    assert.equal(impRes.status, 201);
  });

  it("4. Customer Tags and Bulk Contact Import deduplicate Kuwait phone variants", async () => {
    const tagRes = await owner.post("/api/customers/tags").send({
      name: "VIP Tailors",
      color: "#0F8A7E",
    });
    assert.equal(tagRes.status, 201);
    const tagId = tagRes.body.data.id;

    // Seed an existing customer with local 8-digit phone
    const existing = await owner.post("/api/customers").send({
      full_name: "Existing VIP",
      phone: "99441122",
      branch_id: branch1Id,
    });
    assert.equal(existing.status, 201);

    // Check duplicates with +965 variant and 1 brand-new customer
    const dupCheck = await owner
      .post("/api/customers/import/check-duplicates")
      .send({
        phones: ["+965 9944-1122", "66778899"],
      });
    assert.equal(dupCheck.status, 200);
    assert.equal(Object.keys(dupCheck.body.data.duplicates).length, 1);
    assert.ok(dupCheck.body.data.duplicates["96599441122"]);

    // Bulk import with tag assignment -> skips duplicate, inserts new, applies tag
    const imp = await owner.post("/api/customers/import").send({
      branch_id: branch1Id,
      tag_ids: [tagId],
      tag_existing_duplicates: true,
      contacts: [
        { full_name: "Duplicate VIP", phone: "+96599441122" },
        { full_name: "Fresh Tailor", phone: "66778899", email: "tailor@kw.com" },
      ],
    });
    assert.equal(imp.status, 201);
    assert.equal(imp.body.data.imported_count, 1);
    assert.equal(imp.body.data.skipped_duplicates, 1);
    assert.equal(imp.body.data.tagged_duplicates, 1);
  });
});
