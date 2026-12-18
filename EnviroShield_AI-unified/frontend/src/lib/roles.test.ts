import test from "node:test";
import assert from "node:assert/strict";

import { isAdminDbRole, roleLabel, toAppRole } from "./roles.ts";

test("database owner maps to Admin and viewer maps to Citizen", () => {
  assert.equal(toAppRole("owner"), "admin");
  assert.equal(toAppRole("viewer"), "citizen");
  assert.equal(toAppRole("admin"), "admin");
  assert.equal(toAppRole("citizen"), "citizen");
});

test("unknown or missing roles fall back to the least-privileged Citizen role", () => {
  assert.equal(toAppRole(null), "citizen");
  assert.equal(toAppRole(undefined), "citizen");
  assert.equal(toAppRole("superadmin"), "citizen");
  assert.equal(isAdminDbRole("owner"), true);
  assert.equal(isAdminDbRole("viewer"), false);
  assert.equal(isAdminDbRole("admin-requested-by-client"), false);
});

test("role labels use the R4 names", () => {
  assert.equal(roleLabel("owner"), "Admin");
  assert.equal(roleLabel("viewer"), "Citizen");
  assert.equal(roleLabel(null), "Signed in");
});
