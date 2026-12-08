// Thin, typed wrapper around the AcceptanceEscrow Intelligent Contract.
// Used by both the browser UI (src/main.ts) and the scripted e2e run
// (scripts/e2e.ts), so the scripted cycle exercises the same code path.
import { createClient } from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import { settlementOutcome, type Settlement } from "./settlement";

export const CONTRACT_ADDRESS =
  "0x3957c1Ca1e04A543c25ddee1f1C08cDB337f5458" as const;
export const EXPLORER = "https://explorer-studio.genlayer.com";
export const CHAIN = studionet;

type Client = ReturnType<typeof createClient>;
type Hex = `0x${string}`;

export interface Bounty {
  id: string;
  poster: string;
  title: string;
  spec: string;
  criteria: string[];
  reward: bigint; // wei
  deadline: number; // unix seconds
  max_attempts: number;
  status: "open" | "paid" | "refunded";
  winner: string;
  winning_url: string;
  verdict: string;
}

export interface Judgement {
  met: boolean[];
  passed: boolean;
  summary: string;
}

export interface Attempt {
  used: number;
  last_judgement: Judgement | null;
}

/** Read-only client: talks straight to the studionet RPC, no wallet needed. */
export function readClient(): Client {
  return createClient({ chain: studionet });
}

const toObj = (v: unknown): Record<string, any> =>
  v instanceof Map ? Object.fromEntries(v as Map<string, unknown>) : (v as any);

function normBounty(raw: unknown): Bounty {
  const b = toObj(raw);
  return {
    id: String(b.id),
    poster: String(b.poster),
    title: String(b.title),
    spec: String(b.spec),
    criteria: Array.from(b.criteria ?? []).map(String),
    reward: BigInt(b.reward),
    deadline: Number(b.deadline),
    max_attempts: Number(b.max_attempts),
    status: b.status,
    winner: String(b.winner ?? ""),
    winning_url: String(b.winning_url ?? ""),
    verdict: String(b.verdict ?? ""),
  };
}

async function read(c: Client, functionName: string, args: any[] = []) {
  return c.readContract({ address: CONTRACT_ADDRESS, functionName, args });
}

export async function getBounty(c: Client, id: string): Promise<Bounty> {
  return normBounty(await read(c, "get_bounty", [id]));
}

export async function getOpenBountyIds(c: Client): Promise<string[]> {
  return Array.from((await read(c, "get_open_bounties")) as any[]).map(String);
}

/**
 * The contract exposes get_bounty(id) with sequential ids but no counter view,
 * so we walk ids from 0 until get_bounty reverts ("Unknown bounty").
 */
export async function listBounties(c: Client, max = 200): Promise<Bounty[]> {
  const out: Bounty[] = [];
  for (let i = 0; i < max; i++) {
    try {
      out.push(await getBounty(c, String(i)));
    } catch (e) {
      // Past the last id the call reverts with "Unknown bounty"; studionet's
      // gen_call surfaces that as a generic "execution failed".
      const m = String((e as any)?.details ?? "") + String((e as Error)?.message ?? e);
      if (/Unknown bounty|execution failed/i.test(m)) break;
      throw e;
    }
  }
  return out;
}

export async function getAttempt(c: Client, id: string, worker: string): Promise<Attempt> {
  const a = toObj(await read(c, "get_attempt", [id, worker]));
  const j = a.last_judgement ? toObj(a.last_judgement) : null;
  return {
    used: Number(a.used),
    last_judgement: j
      ? { met: Array.from(j.met ?? []).map(Boolean), passed: !!j.passed, summary: String(j.summary ?? "") }
      : null,
  };
}

/**
 * Token the worker must publish verbatim on their deliverable page. It is derived from
 * the contract, bounty id and worker address, and checked by leader and validators
 * before the LLM runs, so someone else's page cannot win the bounty.
 */
export async function getClaimToken(c: Client, id: string, worker: string): Promise<string> {
  return String(await read(c, "get_claim_token", [id, worker]));
}

export async function getCredit(c: Client, account: string): Promise<bigint> {
  return BigInt((await read(c, "get_credit", [account])) as any);
}

// ------------------------------------------------------------------ writes
export interface WriteResult {
  hash: Hex;
  receipt: any;
  /** true only when FINALIZED, validators agreed, and execution FINISHED_WITH_RETURN */
  ok: boolean;
  settlement: Settlement;
}

async function write(
  c: Client,
  functionName: string,
  args: any[],
  value: bigint = 0n,
  onHash?: (h: Hex) => void,
): Promise<WriteResult> {
  let fees: any;
  try {
    fees = await c.estimateTransactionFees();
  } catch {
    fees = undefined; // studionet may not enforce a fee policy
  }
  const hash = (await c.writeContract({
    address: CONTRACT_ADDRESS,
    functionName,
    args,
    value,
    ...(fees ? { fees: { distribution: fees.distribution, feeValue: fees.feeValue } } : {}),
  })) as Hex;
  onHash?.(hash);
  // Wait for FINALIZED, not ACCEPTED: an accepted tx can still be appealed and
  // flipped, so success (a payout, a refund, a withdrawal) is only reported once
  // the decision is final. LLM judgement + consensus + the finality window can
  // take a while, so poll for up to ~30 minutes.
  const receipt = await c.waitForTransactionReceipt({
    hash: hash as any,
    waitUntil: "finalized",
    interval: 5000,
    retries: 360,
  });
  const settlement = settlementOutcome(receipt);
  return { hash, receipt, ok: settlement.ok, settlement };
}

export const createBounty = (
  c: Client,
  p: { title: string; spec: string; criteria: string[]; durationSeconds: number; maxAttempts: number; rewardWei: bigint },
  onHash?: (h: Hex) => void,
) =>
  write(c, "create_bounty", [p.title, p.spec, p.criteria, p.durationSeconds, p.maxAttempts], p.rewardWei, onHash);

/** Submitting IS the evaluation: the contract fetches the URL and validators judge it in this tx. */
export const submitWork = (c: Client, id: string, url: string, onHash?: (h: Hex) => void) =>
  write(c, "submit", [id, url], 0n, onHash);

export const reclaim = (c: Client, id: string, onHash?: (h: Hex) => void) =>
  write(c, "reclaim", [id], 0n, onHash);

export const withdraw = (c: Client, onHash?: (h: Hex) => void) => write(c, "withdraw", [], 0n, onHash);

export const fmtGen = (wei: bigint) => {
  const s = (Number(wei) / 1e18).toLocaleString(undefined, { maximumFractionDigits: 4 });
  return `${s} GEN`;
};
