import test from "node:test";
import assert from "node:assert/strict";
import sequelize from "../../config/database.js";
import {
  buildBranchVisibilityLiteral,
  canBranchAccessItem,
  attachSharedBranchesToItems,
  syncItemSharedBranches,
} from "./inventorySharing.helper.js";

test("buildBranchVisibilityLiteral builds safe EXISTS SQL predicate for branch visibility", () => {
  const literal = buildBranchVisibilityLiteral("tenant_test", [1, 3, "bad", 3]);
  assert.match(literal.val, /"InventoryItem"\."branch_id" IN \(1,3\)/);
  assert.match(literal.val, /"InventoryItem"\."is_shared_all_branches" = true/);
  assert.match(literal.val, /EXISTS \(SELECT 1 FROM "tenant_test"\.inventory_item_branches/);
  assert.throws(() => buildBranchVisibilityLiteral('bad"; DROP TABLE x;', [1]));
});

test("canBranchAccessItem allows owner branch, shared-all, and explicit shared branch", async (t) => {
  const origQuery = sequelize.query;
  sequelize.query = async (sql, opts) => {
    if (opts?.replacements?.branchId === 2) return [{ ok: 1 }];
    return [];
  };
  t.after(() => {
    sequelize.query = origQuery;
  });

  // Owning branch -> true without DB hit
  assert.equal(
    await canBranchAccessItem("tenant_test", { id: 10, branch_id: 1, is_shared_all_branches: false }, 1),
    true,
  );
  // Shared with all branches -> true without DB hit
  assert.equal(
    await canBranchAccessItem("tenant_test", { id: 10, branch_id: 1, is_shared_all_branches: true }, 99),
    true,
  );
  // Explicitly shared with branch 2 -> true
  assert.equal(
    await canBranchAccessItem("tenant_test", { id: 10, branch_id: 1, is_shared_all_branches: false }, 2),
    true,
  );
  // Not shared with branch 3 -> false
  assert.equal(
    await canBranchAccessItem("tenant_test", { id: 10, branch_id: 1, is_shared_all_branches: false }, 3),
    false,
  );
});

test("attachSharedBranchesToItems batches in 1 query and degrades gracefully on 42P01", async (t) => {
  const origQuery = sequelize.query;
  let calls = 0;
  sequelize.query = async () => {
    calls += 1;
    return [
      { inventory_item_id: 5, branch_id: 2 },
      { inventory_item_id: 5, branch_id: 3 },
    ];
  };
  t.after(() => {
    sequelize.query = origQuery;
  });

  const enriched = await attachSharedBranchesToItems("tenant_test", [
    { id: 5, branch_id: 1, is_shared_all_branches: false },
    { id: 6, branch_id: 1, is_shared_all_branches: true },
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(enriched[0].shared_branch_ids, [2, 3]);
  assert.deepEqual(enriched[1].shared_branch_ids, []);
  assert.equal(enriched[1].is_shared_all_branches, true);

  // Simulate missing table during rolling deploy
  sequelize.query = async () => {
    const err = new Error("missing relation");
    err.original = { code: "42P01" };
    throw err;
  };
  const fallback = await attachSharedBranchesToItems("tenant_test", [
    { id: 5, branch_id: 1 },
  ]);
  assert.deepEqual(fallback[0].shared_branch_ids, []);
});

test("syncItemSharedBranches excludes owningBranchId and rejects non-existent branch IDs", async (t) => {
  const origQuery = sequelize.query;
  sequelize.query = async () => [{ id: 2 }];
  t.after(() => {
    sequelize.query = origQuery;
  });

  await assert.rejects(
    () => syncItemSharedBranches("tenant_test", 10, [1, 2, 999], 1),
    (err) => err.statusCode === 400,
  );
});
