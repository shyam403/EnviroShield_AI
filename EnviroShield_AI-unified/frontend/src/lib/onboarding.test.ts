import assert from "node:assert/strict";
import test from "node:test";

import { ONBOARDING_STEP_COUNT } from "./onboarding.ts";

test("first-run onboarding has no more than five steps", () => {
  assert.equal(ONBOARDING_STEP_COUNT, 5);
});
