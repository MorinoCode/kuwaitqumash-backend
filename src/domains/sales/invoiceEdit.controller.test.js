import test from "node:test";
import assert from "node:assert/strict";
import { resolveValidatedSaleDate, updateInvoice } from "./invoiceEdit.controller.js";

test("resolveValidatedSaleDate blocks future dates for all roles", () => {
  const fixedNow = new Date("2026-05-15T10:00:00.000Z"); // 13:00 KWT
  assert.throws(
    () => resolveValidatedSaleDate("2026-05-16", "store_owner", fixedNow),
    (err) => err.statusCode === 400 && /Future/.test(err.message),
  );
  assert.throws(
    () => resolveValidatedSaleDate("2026-02-31", "store_owner", fixedNow),
    (err) => err.statusCode === 400,
  );
});

test("resolveValidatedSaleDate allows unlimited backdate for store_owner & branch_manager, 30d cap for sales_man", () => {
  const fixedNow = new Date("2026-05-15T10:00:00.000Z");

  // Yesterday works for everyone
  const yest = resolveValidatedSaleDate("2026-05-14", "sales_man", fixedNow);
  assert.equal(yest.isBackdated, true);
  assert.equal(yest.saleDateYmd, "2026-05-14");
  assert.equal(yest.effectiveDate.toISOString(), "2026-05-14T09:00:00.000Z");

  // 60 days ago blocked for sales_man
  assert.throws(
    () => resolveValidatedSaleDate("2026-03-10", "sales_man", fixedNow),
    (err) => err.statusCode === 403,
  );

  // 60 days ago allowed for store_owner & branch_manager
  const ownerOld = resolveValidatedSaleDate("2026-03-10", "store_owner", fixedNow);
  assert.equal(ownerOld.isBackdated, true);
  const managerOld = resolveValidatedSaleDate("2026-03-10", "branch_manager", fixedNow);
  assert.equal(managerOld.isBackdated, true);

  // Today keeps current wall-clock timestamp and isBackdated = false
  const today = resolveValidatedSaleDate("2026-05-15", "sales_man", fixedNow);
  assert.equal(today.isBackdated, false);
  assert.equal(today.effectiveDate.getTime(), fixedNow.getTime());
});

test("updateInvoice rejects sales_man with 403", async () => {
  let statusCode = 0;
  let body = null;
  const req = {
    tenant: { db_schema: "tenant_test", slug: "test" },
    user: { id: 5, role: "sales_man", branch_id: 1 },
    params: { id: "10" },
    body: { notes: "hack" },
  };
  const res = {
    status(c) {
      statusCode = c;
      return this;
    },
    json(payload) {
      body = payload;
    },
  };
  await updateInvoice(req, res);
  assert.equal(statusCode, 403);
  assert.match(body.message, /store owners and branch managers/i);
});
