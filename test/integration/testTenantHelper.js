import crypto from "node:crypto";
import request from "supertest";
import { app } from "../../src/app.js";
import sequelize from "../../src/config/database.js";
import Tenant from "../../src/domains/platform/tenant.model.js";
import { provisionStore } from "../../src/domains/platform/tenantProvisioning.service.js";
import { invalidateTenantCache } from "../../src/utils/tenant-cache.js";

/**
 * Provisions a real ephemeral tenant schema in PostgreSQL for integration testing.
 * Always pair with `cleanupIntegrationTenant(ctx)` inside an `after()` / `finally` block.
 */
export async function createIntegrationTenant(prefix = "intqa") {
  const rand = crypto.randomBytes(4).toString("hex");
  const storeName = `${prefix}-${rand}`;
  const username = `owner_${rand}`;
  const password = "Password123!";

  const tenant = await provisionStore({
    store_name: storeName,
    owner_name: "Integration Owner",
    phone: `99${String(Math.floor(100000 + Math.random() * 899999))}`,
    username,
    password,
    subscription_status: "active",
  });

  return {
    tenant,
    slug: tenant.slug,
    schema: tenant.db_schema,
    ownerCredentials: { username, password },
  };
}

/**
 * Logs in a tenant user via real POST /api/auth/login and returns an authenticated helper
 * that automatically sends both the HttpOnly cookie and `x-tenant-id` header.
 */
export async function loginAs(slug, username, password) {
  const res = await request(app)
    .post("/api/auth/login")
    .set("x-tenant-id", slug)
    .send({ username, password });

  if (res.status !== 200) {
    throw new Error(
      `Integration login failed for ${username}@${slug}: HTTP ${res.status} ${JSON.stringify(res.body)}`,
    );
  }

  const cookies = res.headers["set-cookie"] || [];
  const cookieHeader = cookies.map((c) => c.split(";")[0]).join("; ");

  const authed = (method, path) =>
    request(app)[method](path).set("x-tenant-id", slug).set("Cookie", cookieHeader);

  return {
    user: res.body?.user || res.body?.data?.user || res.body,
    cookieHeader,
    get: (path) => authed("get", path),
    post: (path) => authed("post", path),
    put: (path) => authed("put", path),
    delete: (path) => authed("delete", path),
  };
}

/**
 * Drops the ephemeral tenant PostgreSQL schema and deletes its public.tenants row.
 */
export async function cleanupIntegrationTenant(ctx) {
  if (!ctx?.tenant) return;
  const { id, slug, db_schema } = ctx.tenant;
  try {
    if (db_schema && /^tenant_[a-zA-Z0-9_]+$/.test(db_schema)) {
      await sequelize.query(`DROP SCHEMA IF EXISTS "${db_schema}" CASCADE`);
    }
  } catch {
    // best-effort cleanup
  }
  try {
    await Tenant.destroy({ where: { id } });
  } catch {
    // best-effort cleanup
  }
  try {
    await invalidateTenantCache(slug);
  } catch {
    // best-effort cleanup
  }
}
