import { createClient, createAccount, generatePrivateKey } from "genlayer-js";
import * as E from "./escrow";

type Client = ReturnType<typeof createClient>;
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const short = (a: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");
const txLink = (h: string) => `<a class="mono" target="_blank" rel="noopener" href="${E.EXPLORER}/tx/${h}">${short(h)}</a>`;

const reader = E.readClient();
let writer: Client | null = null;
let me = "";
let mode: "demo" | "metamask" | "" = "";
let busy = false;

// ------------------------------------------------------------------ wallet
const DEMO_KEY = "gl-bounty-demo-key";

async function fundDemo(addr: string) {
  // studionet faucet RPC (test GEN only)
  await fetch(E.CHAIN.rpcUrls.default.http[0], {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sim_fundAccount", params: [addr, 10 ** 20] }),
  });
}

async function useDemo() {
  let k = localStorage.getItem(DEMO_KEY) as `0x${string}` | null;
  const fresh = !k;
  if (!k) {
    k = generatePrivateKey();
    localStorage.setItem(DEMO_KEY, k);
  }
  const acct = createAccount(k);
  writer = createClient({ chain: E.CHAIN, account: acct });
  me = acct.address;
  mode = "demo";
  if (fresh) await fundDemo(me);
  await renderWallet();
  await loadBounties();
}

async function useMetaMask() {
  const eth = (window as any).ethereum;
  if (!eth) return alert("MetaMask not found. Use the demo account instead.");
  const [addr] = await eth.request({ method: "eth_requestAccounts" });
  writer = createClient({ chain: E.CHAIN, account: addr, provider: eth } as any);
  await writer.connect("studionet"); // adds / switches the GenLayer Studio network
  me = addr;
  mode = "metamask";
  await renderWallet();
  await loadBounties();
}

async function renderWallet() {
  const w = $("#wallet");
  if (!me) {
    w.innerHTML = `<b>Connect to post or submit</b>
      <div class="btns"><button id="mm">MetaMask</button><button id="demo" class="ghost">Demo account</button></div>
      <span class="small">Demo = a throwaway studionet key kept in this browser, auto-funded with test GEN.</span>`;
    $("#mm").onclick = () => useMetaMask().catch(err);
    $("#demo").onclick = () => useDemo().catch(err);
    return;
  }
  const [bal, credit] = await Promise.all([
    reader.getBalance({ address: me as `0x${string}` }).catch(() => 0n),
    E.getCredit(reader, me).catch(() => 0n),
  ]);
  w.innerHTML = `<div><b>${mode === "demo" ? "Demo account" : "MetaMask"}</b> <span class="mono">${esc(me)}</span></div>
    <div>Balance: <b>${E.fmtGen(bal)}</b> · Claimable: <b>${E.fmtGen(credit)}</b></div>
    <div class="btns">
      <button id="wd" ${credit > 0n ? "" : "disabled"}>Withdraw ${credit > 0n ? E.fmtGen(credit) : ""}</button>
      ${mode === "demo" ? `<button id="fund" class="ghost">Top up test GEN</button>` : ""}
      <button id="out" class="ghost">Disconnect</button>
    </div><div class="status" id="wallet-status"></div>
    <span class="small">Withdrawn GEN reaches your balance when the tx finalizes (a few minutes on studionet).</span>`;
  $("#out").onclick = () => { me = ""; writer = null; mode = ""; renderWallet(); loadBounties(); };
  if (mode === "demo") $("#fund").onclick = async () => { await fundDemo(me); renderWallet(); };
  $("#wd").onclick = () =>
    run($("#wallet-status"), "Withdrawing", (cb) => E.withdraw(writer!, cb));
}

function err(e: unknown) {
  console.error(e);
  alert(String((e as Error)?.message ?? e).slice(0, 400));
}

/** Run a write, streaming tx hash + outcome into a status element, then refresh. */
async function run(el: HTMLElement, label: string, fn: (cb: (h: string) => void) => Promise<E.WriteResult>) {
  if (!writer) return err("Connect a wallet first");
  if (busy) return;
  busy = true;
  const locked = Array.from(document.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
  locked.forEach((b) => (b.disabled = true));
  el.className = "status";
  el.innerHTML = `${label}… waiting for signature`;
  try {
    const r = await fn((h) => (el.innerHTML = `${label}… tx ${txLink(h)} sent, waiting for validator consensus and finalization (can take several minutes)`));
    el.className = `status ${r.ok ? "ok" : "err"}`;
    el.innerHTML = r.ok
      ? `Finalized — validators agreed (${esc(r.settlement.consensus)}) — tx ${txLink(r.hash)}`
      : `Not settled: ${esc(r.settlement.reason)} — tx ${txLink(r.hash)} (see explorer)`;
  } catch (e) {
    el.className = "status err";
    el.textContent = String((e as Error)?.message ?? e).slice(0, 300);
  } finally {
    busy = false;
    locked.forEach((b) => (b.disabled = false));
    const msg = el.innerHTML, cls = el.className, id = el.id;
    await renderWallet().catch(() => {});
    await loadBounties().catch(() => {});
    // the card may have been re-rendered; keep the outcome visible
    const again = document.getElementById(id);
    if (again) { again.innerHTML = msg; again.className = cls; }
  }
}

// ---------------------------------------------------------------- bounties
async function loadBounties() {
  const box = $("#bounties");
  let list: E.Bounty[];
  try {
    list = await E.listBounties(reader);
  } catch (e) {
    box.innerHTML = `<p class="status err">Could not read the contract: ${esc(String((e as Error).message ?? e))}</p>`;
    return;
  }
  const onlyOpen = $<HTMLInputElement>("#only-open").checked;
  const now = Date.now() / 1000;
  const shown = list.filter((b) => !onlyOpen || b.status === "open").reverse();
  if (!shown.length) {
    box.innerHTML = `<p class="small">No bounties yet. Post the first one.</p>`;
    return;
  }
  const attempts = me
    ? await Promise.all(shown.map((b) => E.getAttempt(reader, b.id, me).catch(() => null)))
    : shown.map(() => null);

  // For paid bounties also show the winning submission's per-criterion verdict.
  const winning = await Promise.all(
    shown.map((b) => (b.status === "paid" && b.winner ? E.getAttempt(reader, b.id, b.winner).catch(() => null) : null)),
  );
  // Per-worker claim tokens for open bounties (null if the deployed contract predates get_claim_token).
  const tokens = await Promise.all(
    shown.map((b) => (me && b.status === "open" ? E.getClaimToken(reader, b.id, me).catch(() => null) : null)),
  );
  box.innerHTML = shown.map((b, i) => card(b, attempts[i], winning[i], now, tokens[i])).join("");
  shown.forEach((b) => {
    const sub = document.getElementById(`sub-${b.id}`);
    if (sub)
      sub.onclick = () => {
        const url = (document.getElementById(`url-${b.id}`) as HTMLInputElement).value.trim();
        if (!url.startsWith("https://")) return err("Deliverable must be an https:// URL");
        run($(`#st-${b.id}`), "Submitting & evaluating", (cb) => E.submitWork(writer!, b.id, url, cb));
      };
    const rc = document.getElementById(`rc-${b.id}`);
    if (rc) rc.onclick = () => run($(`#st-${b.id}`), "Reclaiming", (cb) => E.reclaim(writer!, b.id, cb));
  });
}

function card(b: E.Bounty, att: E.Attempt | null, win: E.Attempt | null, now: number, token: string | null = null) {
  const expired = b.status === "open" && now > b.deadline;
  const pill = expired ? `<span class="pill expired">expired</span>` : `<span class="pill ${b.status}">${b.status}</span>`;
  const mine = !!att?.last_judgement;
  const j = att?.last_judgement ?? win?.last_judgement ?? null;
  const crit = b.criteria
    .map((c, i) => {
      const m = j ? (j.met[i] ? `<span class="mark y">✓</span>` : `<span class="mark n">✗</span>`) : `<span class="mark q">•</span>`;
      return `<li>${m}<span>${esc(c)}</span></li>`;
    })
    .join("");
  const isPoster = me && me.toLowerCase() === b.poster.toLowerCase();
  let actions = "";
  if (b.status === "open" && !expired && me && !isPoster) {
    const left = b.max_attempts - (att?.used ?? 0);
    actions = left > 0
      ? `${token ? `<div class="small">Put your claim token on the page you submit (it must appear verbatim, or the submission is rejected): <span class="mono">${esc(token)}</span></div>` : ""}
         <div class="submit-row"><input id="url-${b.id}" placeholder="https://link-to-your-work" />
         <button id="sub-${b.id}">Submit &amp; evaluate</button></div>
         <span class="small">${left} of ${b.max_attempts} attempts left for you</span>`
      : `<span class="small">You have used all ${b.max_attempts} attempts.</span>`;
  } else if (b.status === "open" && expired && isPoster) {
    actions = `<button id="rc-${b.id}">Reclaim ${E.fmtGen(b.reward)}</button>`;
  } else if (b.status === "open" && isPoster) {
    actions = `<span class="small">You posted this. Reclaim unlocks after the deadline if nobody passes.</span>`;
  } else if (b.status === "open" && !me) {
    actions = `<span class="small">Connect a wallet to submit work.</span>`;
  }
  return `<article class="card">
    <div class="card-top"><h3>#${b.id} · ${esc(b.title)}</h3>${pill}</div>
    <div class="meta"><span><b>${E.fmtGen(b.reward)}</b></span>
      <span>Deadline ${new Date(b.deadline * 1000).toLocaleString()}</span>
      <span>Poster <span class="mono">${short(b.poster)}</span></span>
      <span>Max ${b.max_attempts} attempts / worker</span></div>
    <p>${esc(b.spec)}</p>
    <ul class="crit">${crit}</ul>
    ${j && mine ? `<div class="verdict ${j.passed ? "pass" : "fail"}"><b>Your last verdict: ${j.passed ? "PASSED" : "NOT ACCEPTED"}</b> — ${esc(j.summary)}</div>` : ""}
    ${j && !mine ? `<div class="small">✓/✗ = validators' verdict on the winning submission</div>` : ""}
    ${b.status === "paid" ? `<div class="verdict pass"><b>Paid to <span class="mono">${short(b.winner)}</span></b> for
        <a href="${esc(b.winning_url)}" target="_blank" rel="noopener">this submission</a>. Validators: ${esc(b.verdict)}</div>` : ""}
    ${actions}
    <div class="status" id="st-${b.id}"></div>
  </article>`;
}

// ------------------------------------------------------------------ create
$<HTMLFormElement>("#create-form").onsubmit = (ev) => {
  ev.preventDefault();
  const f = new FormData(ev.target as HTMLFormElement);
  const criteria = String(f.get("criteria")).split("\n").map((s) => s.trim()).filter(Boolean);
  if (criteria.length < 1 || criteria.length > 8) return err("Write 1–8 criteria, one per line");
  const rewardWei = BigInt(Math.round(Number(f.get("reward")) * 1e6)) * 10n ** 12n;
  run($("#create-status"), "Posting bounty", (cb) =>
    E.createBounty(writer!, {
      title: String(f.get("title")),
      spec: String(f.get("spec")),
      criteria,
      durationSeconds: Math.max(1, Number(f.get("hours"))) * 3600,
      maxAttempts: Number(f.get("attempts")),
      rewardWei,
    }, cb),
  );
};

$("#refresh").onclick = () => loadBounties();
$<HTMLInputElement>("#only-open").onchange = () => loadBounties();
const cl = $<HTMLAnchorElement>("#contract-link");
cl.href = `${E.EXPLORER}/address/${E.CONTRACT_ADDRESS}`;
cl.textContent = short(E.CONTRACT_ADDRESS);
(async () => {
  if (localStorage.getItem(DEMO_KEY)) await useDemo().catch(() => renderWallet());
  else { await renderWallet(); await loadBounties(); }
})();
