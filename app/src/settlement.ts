// Decide whether a GenLayer transaction is *settled*: only FINALIZED (past the
// appeal window), with validators agreeing and the contract finishing with a
// return value. ACCEPTED is not final (it can still be appealed and flipped), so
// the app and the e2e script never report success at ACCEPTED.
import {
  ExecutionResult,
  TransactionResult,
  TransactionStatus,
  executionResultNumberToName,
  transactionResultNumberToName,
  transactionsStatusNumberToName,
} from "genlayer-js/types";

export interface Settlement {
  ok: boolean;
  status: string;      // e.g. FINALIZED
  consensus: string;   // e.g. MAJORITY_AGREE
  execution: string;   // e.g. FINISHED_WITH_RETURN
  reason: string;      // human-readable when !ok, "" when ok
}

const AGREEING: string[] = [TransactionResult.MAJORITY_AGREE, TransactionResult.AGREE];

const byName = (named: unknown, raw: unknown, table: Record<string, string>): string => {
  if (typeof named === "string" && named) return named;
  if (raw === undefined || raw === null || raw === "") return "";
  const s = String(raw);
  return table[s] ?? s; // numeric code -> name, or already a name
};

/** Inspect a genlayer-js receipt / transaction and say whether it settled successfully. */
export function settlementOutcome(tx: any): Settlement {
  const status = byName(tx?.statusName, tx?.status, transactionsStatusNumberToName as any);
  const consensus = byName(tx?.resultName, tx?.result, transactionResultNumberToName as any);
  const execution = byName(tx?.txExecutionResultName, tx?.txExecutionResult, executionResultNumberToName as any);
  let reason = "";
  if (status !== TransactionStatus.FINALIZED) reason = `not finalized (status ${status || "unknown"})`;
  else if (!AGREEING.includes(consensus)) reason = `validators did not agree (consensus ${consensus || "unknown"})`;
  else if (execution !== ExecutionResult.FINISHED_WITH_RETURN) reason = `contract did not finish with a return (${execution || "unknown"})`;
  return { ok: reason === "", status, consensus, execution, reason };
}
