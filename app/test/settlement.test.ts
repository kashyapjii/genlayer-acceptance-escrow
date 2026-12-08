// Unit checks for the settlement helper: run with `npm test` (node:test via tsx).
import { test } from "node:test";
import assert from "node:assert/strict";
import { settlementOutcome } from "../src/settlement";

const good = { statusName: "FINALIZED", resultName: "MAJORITY_AGREE", txExecutionResultName: "FINISHED_WITH_RETURN" };

test("finalized + majority agree + finished with return is success", () => {
  const s = settlementOutcome(good);
  assert.equal(s.ok, true);
  assert.equal(s.reason, "");
});

test("ACCEPTED is never reported as success, even with agreement and a return", () => {
  const s = settlementOutcome({ ...good, statusName: "ACCEPTED" });
  assert.equal(s.ok, false);
  assert.match(s.reason, /not finalized/);
});

test("finalized but validators disagreed / timed out is not success", () => {
  for (const r of ["MAJORITY_DISAGREE", "NO_MAJORITY", "MAJORITY_TIMEOUT", "DETERMINISTIC_VIOLATION", "IDLE"]) {
    assert.equal(settlementOutcome({ ...good, resultName: r }).ok, false, r);
  }
  assert.equal(settlementOutcome({ statusName: "FINALIZED", txExecutionResultName: "FINISHED_WITH_RETURN" }).ok, false);
});

test("finalized with a contract error (e.g. MALFORMED_JUDGEMENT revert) is not success", () => {
  for (const e of ["FINISHED_WITH_ERROR", "NONDET_DISAGREE", "TIMEOUT", "NOT_VOTED"]) {
    assert.equal(settlementOutcome({ ...good, txExecutionResultName: e }).ok, false, e);
  }
});

test("numeric codes are mapped (status 7 = FINALIZED, result 1 = MAJORITY_AGREE, exec 1 = FINISHED_WITH_RETURN)", () => {
  assert.equal(settlementOutcome({ status: 7, result: 1, txExecutionResult: 1 }).ok, true);
  assert.equal(settlementOutcome({ status: 5, result: 1, txExecutionResult: 1 }).ok, false); // 5 = ACCEPTED
  assert.equal(settlementOutcome({ status: 7, result: 1, txExecutionResult: 2 }).ok, false); // with error
});

test("missing / empty receipt is not success", () => {
  assert.equal(settlementOutcome(undefined).ok, false);
  assert.equal(settlementOutcome({}).ok, false);
});
