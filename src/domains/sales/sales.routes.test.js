import test from "node:test";
import assert from "node:assert/strict";
import router from "./sales.routes.js";

const routes = [
  ["post", "/create"],
  ["get", "/email-status"],
  ["get", "/shift-summary"],
  ["get", "/shift-summary/pdf"],
  ["post", "/shift-summary/send-email"],
  ["post", "/shift-summary/send-whatsapp"],
  ["get", "/invoices"],
  ["put", "/invoices/:id"],
  ["get", "/invoices/:id/pdf"],
  ["get", "/invoices/:id/b2b-export"],
  ["post", "/invoices/:id/payments"],
  ["post", "/invoices/:id/convert-proforma"],
  ["post", "/invoices/:id/void"],
  ["post", "/invoices/:id/send-whatsapp"],
  ["post", "/invoices/:id/send-email"],
  ["get", "/report/excel"],
  ["get", "/:id"],
];

const has = (method, path) =>
  router.stack.some(
    (layer) => layer.route && layer.route.path === path && layer.route.methods[method],
  );

test("sales router registers every documented route", () => {
  for (const [method, path] of routes) {
    assert.ok(has(method, path), `missing ${method.toUpperCase()} ${path}`);
  }
});

test("sales router mounts the expected middleware chain", () => {
  assert.equal(
    router.stack.filter((layer) => !layer.route).length >= 2,
    true,
    "tenant and auth middlewares must guard the router",
  );
});

test("sales router does not mount unexpected handlers", () => {
  const mounted = router.stack.filter((layer) => layer.route).length;
  assert.equal(mounted, routes.length);
});
