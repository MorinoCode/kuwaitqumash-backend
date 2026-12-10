import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { app } from "../../src/app.js";
import {
  createIntegrationTenant,
  loginAs,
  cleanupIntegrationTenant,
} from "./testTenantHelper.js";

describe("Integration: Auth, Multi-Tenant Isolation & Role RBAC", () => {
  let tenantA;
  let tenantB;
  let ownerA;
  let ownerB;
  let branch1Id;
  let branch2Id;
  let branch1ItemId;
  let salesmanB2;
  let managerB1;

  before(async () => {
    tenantA = await createIntegrationTenant("rbacA");
    tenantB = await createIntegrationTenant("rbacB");
    ownerA = await loginAs(
      tenantA.slug,
      tenantA.ownerCredentials.username,
      tenantA.ownerCredentials.password,
    );
    ownerB = await loginAs(
      tenantB.slug,
      tenantB.ownerCredentials.username,
      tenantB.ownerCredentials.password,
    );
  });

  after(async () => {
    await cleanupIntegrationTenant(tenantA);
    await cleanupIntegrationTenant(tenantB);
  });

  it("rejects requests without x-tenant-id and rejects wrong password with 401", async () => {
    const noTenant = await request(app).get("/api/inventory");
    assert.equal(noTenant.status, 400);

    const badPass = await request(app)
      .post("/api/auth/login")
      .set("x-tenant-id", tenantA.slug)
      .send({
        username: tenantA.ownerCredentials.username,
        password: "WrongPassword999!",
      });
    assert.equal(badPass.status, 401);
  });

  it("returns authenticated profile on /api/auth/me and blocks cross-tenant token reuse", async () => {
    const me = await ownerA.get("/api/auth/me");
    assert.equal(me.status, 200);
    assert.equal(me.body?.data?.role || me.body?.user?.role || me.body?.role, "store_owner");

    // Create a secret item in tenantB
    const branchesB = await ownerB.get("/api/manage/branches");
    const branchBId = branchesB.body.data[0].id;
    const itemB = await ownerB.post("/api/inventory").send({
      branch_id: branchBId,
      fabric_type: "Silk",
      item_name: "Tenant B Secret Silk",
      length_m: 25,
      quantity: 1,
      cost_per_meter: 5,
      price_per_meter: 12,
    });
    assert.equal(itemB.status, 201);

    // OwnerA tries to use OwnerA's JWT cookie against TenantB header -> MUST fail
    const crossTenant = await request(app)
      .get("/api/inventory")
      .set("x-tenant-id", tenantB.slug)
      .set("Cookie", ownerA.cookieHeader);
    assert.ok(
      [401, 403].includes(crossTenant.status),
      `Cross-tenant access must be blocked (got ${crossTenant.status})`,
    );

    // OwnerA reading TenantA inventory must NEVER see TenantB's item
    const invA = await ownerA.get("/api/inventory");
    assert.equal(invA.status, 200);
    const itemsA = invA.body?.data || [];
    assert.equal(
      itemsA.some((i) => i.item_name === "Tenant B Secret Silk"),
      false,
    );
  });

  it("enforces strict RBAC for sales_man and branch_manager across branches and management", async () => {
    const branchesRes = await ownerA.get("/api/manage/branches");
    assert.equal(branchesRes.status, 200);
    branch1Id = branchesRes.body.data[0].id;

    // Create Branch 2
    const b2Res = await ownerA.post("/api/manage/branches").send({
      name: "Salmiya Branch",
      location: "Salem Al-Mubarak St",
      phone: "99112233",
    });
    assert.equal(b2Res.status, 201);
    branch2Id = b2Res.body.data.id;

    // Create private item in Branch 1
    const item1 = await ownerA.post("/api/inventory").send({
      branch_id: branch1Id,
      fabric_type: "Cotton",
      item_name: "Branch1 Private Cotton",
      length_m: 30,
      quantity: 1,
      cost_per_meter: 3,
      price_per_meter: 8,
    });
    assert.equal(item1.status, 201);
    branch1ItemId = item1.body?.data?.id || item1.body?.id;

    // Create Branch 2 salesman & Branch 1 manager
    const sRes = await ownerA.post("/api/manage/staff").send({
      full_name: "Branch2 Seller",
      username: "seller_b2",
      password: "Password123!",
      role: "sales_man",
      branch_id: branch2Id,
    });
    assert.equal(sRes.status, 201);

    const mRes = await ownerA.post("/api/manage/staff").send({
      full_name: "Branch1 Manager",
      username: "manager_b1",
      password: "Password123!",
      role: "branch_manager",
      branch_id: branch1Id,
    });
    assert.equal(mRes.status, 201);

    salesmanB2 = await loginAs(tenantA.slug, "seller_b2", "Password123!");
    managerB1 = await loginAs(tenantA.slug, "manager_b1", "Password123!");

    // Salesman cannot create branches, create staff, view owner dashboard, or modify Branch 1 private item
    assert.equal(
      (await salesmanB2.post("/api/manage/branches").send({ name: "Rogue" })).status,
      403,
    );
    assert.equal(
      (
        await salesmanB2.post("/api/manage/staff").send({
          full_name: "Rogue",
          username: "rogue_u",
          password: "Password123!",
          role: "sales_man",
          branch_id: branch2Id,
        })
      ).status,
      403,
    );
    assert.equal((await salesmanB2.get("/api/dashboard/owner")).status, 403);
    assert.equal(
      (
        await salesmanB2.put(`/api/inventory/${branch1ItemId}`).send({
          item_name: "Hacked Name",
        })
      ).status,
      403,
    );

    // Branch manager can view manager dashboard, CANNOT view owner dashboard or create branches
    assert.equal((await managerB1.get("/api/dashboard/manager")).status, 200);
    assert.equal((await managerB1.get("/api/dashboard/owner")).status, 403);
    assert.equal(
      (await managerB1.post("/api/manage/branches").send({ name: "Unauthorized" })).status,
      403,
    );

    // Salesman CAN view salesman dashboard
    assert.equal((await salesmanB2.get("/api/dashboard/salesman")).status, 200);
  });

  it("allows dynamic localhost dev ports in CORS preflight and authenticates platform admin", async () => {
    const preflight = await request(app)
      .options("/api/admin/login")
      .set("Origin", "http://localhost:5176")
      .set("Access-Control-Request-Method", "POST");
    assert.equal(preflight.headers["access-control-allow-origin"], "http://localhost:5176");

    const badAdmin = await request(app)
      .post("/api/admin/login")
      .set("Origin", "http://localhost:5176")
      .send({ email: "wrong@example.com", password: "wrong" });
    assert.equal(badAdmin.status, 401);
    assert.equal(badAdmin.headers["access-control-allow-origin"], "http://localhost:5176");

    if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
      const okAdmin = await request(app)
        .post("/api/admin/login")
        .set("Origin", "http://localhost:5176")
        .send({
          email: process.env.ADMIN_EMAIL,
          password: process.env.ADMIN_PASSWORD,
        });
      assert.equal(okAdmin.status, 200);
      assert.ok(okAdmin.body?.data?.token || okAdmin.body?.token);
    }
  });
});
