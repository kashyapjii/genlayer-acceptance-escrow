// Scripted create -> submit (AI evaluation) -> claim cycle on studionet,
// using the same src/escrow.ts functions the web app calls.
//
//   POSTER_KEY_FILE=... WORKER_KEY_FILE=... DELIVERABLE_URL=https://... npm run e2e
//
// Key files hold throwaway studionet private keys (never commit them).
import { readFileSync, writeFileSync } from "node:fs";
import { createClient, createAccount } from "genlayer-js";
import * as E from "../src/escrow";

const key = (f: string) => {
  const k = readFileSync(f, "utf8").trim();
  return (k.startsWith("0x") ? k : `0x${k}`) as `0x${string}`;
};
const poster = createAccount(key(process.env.POSTER_KEY_FILE!));
const worker = createAccount(key(process.env.WORKER_KEY_FILE!));
const url = process.env.DELIVERABLE_URL!;
const log: Record<string, unknown> = { poster: poster.address, worker: worker.address, deliverable: url };
const save = () => writeFileSync(process.env.OUT ?? "e2e-result.json", JSON.stringify(log, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));

const fund = (a: string) =>
  fetch("https://studio.genlayer.com/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sim_fundAccount", params: [a, 10 ** 20] }),
  });

const asPoster = createClient({ chain: E.CHAIN, account: poster });
const asWorker = createClient({ chain: E.CHAIN, account: worker });
const reader = E.readClient();

async function main() {
  await fund(poster.address);
  await fund(worker.address);

  const before = await E.getOpenBountyIds(reader);
  console.log("open before:", before);

  const c = await E.createBounty(asPoster, {
    title: "README for the GenLayer Bounty Board web app",
    spec: "Write the README for a web app that lets people post GEN bounties judged by a GenLayer Intelligent Contract.",
    criteria: [
      "Explains the use case: bounties whose acceptance is judged by AI validators",
      "Explains why GenLayer validator consensus is central to the app",
      "Gives instructions to run the app locally",
    ],
    durationSeconds: 7 * 24 * 3600,
    maxAttempts: 3,
    rewardWei: 10n ** 17n, // 0.1 GEN
  }, (h) => console.log("create tx", h));
  log.create = { hash: c.hash, ok: c.ok };
  const after = await E.getOpenBountyIds(reader);
  const id = after.filter((x) => !before.includes(x)).pop() ?? after[after.length - 1];
  log.bountyId = id;
  console.log("bounty", id, await E.getBounty(reader, id));
  save();

  const s = await E.submitWork(asWorker, id, url, (h) => console.log("submit tx", h));
  log.submit = { hash: s.hash, ok: s.ok };
  const att = await E.getAttempt(reader, id, worker.address);
  const b = await E.getBounty(reader, id);
  log.judgement = att.last_judgement;
  log.statusAfterSubmit = b.status;
  console.log("judgement", att, "status", b.status);
  save();

  const credit = await E.getCredit(reader, worker.address);
  log.creditBefore = credit;
  if (credit > 0n) {
    const w = await E.withdraw(asWorker, (h) => console.log("withdraw tx", h));
    log.withdraw = { hash: w.hash, ok: w.ok, exec: (w.receipt as any)?.txExecutionResultName };
    log.creditAfter = await E.getCredit(reader, worker.address);
  }
  save();
  console.log(JSON.stringify(log, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
}
main().catch((e) => {
  log.error = String(e?.message ?? e);
  save();
  console.error(e);
  process.exit(1);
});
