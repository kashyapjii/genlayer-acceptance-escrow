# GenLayer Bounty Board

**Live app:** https://kashyapjii.github.io/genlayer-acceptance-escrow/
**Contract:** [`AcceptanceEscrow`](../contracts/acceptance_escrow.py) on GenLayer studionet at
[`0x3957c1Ca1e04A543c25ddee1f1C08cDB337f5458`](https://explorer-studio.genlayer.com/address/0x3957c1Ca1e04A543c25ddee1f1C08cDB337f5458)

A bounty board where **AI validators decide whether work is accepted**. A poster locks GEN together with a
spec and up to 8 plain-language acceptance criteria. A worker submits a public link to their work. The
GenLayer Intelligent Contract fetches that page, every validator judges it against each criterion with an
LLM, and the reward is released only if the validators agree that **all** criteria are met.

## Use case

Freelance and community bounties (docs, copywriting, design write-ups, research notes, landing pages) are
judged on things code cannot check: "explains X clearly", "mentions Y", "has a call to action". Today that
means trusting the poster to be fair, or paying an arbiter. Here the escrow itself reads the deliverable
and pays out by rule, with per-criterion feedback so workers know what to fix on their next attempt.

## Why GenLayer is central

The core step of the app, *is this submission acceptable?*, is a subjective judgement over live web
content. A normal smart contract cannot fetch a web page or read prose, and an oracle would put one party
back in charge of the money. GenLayer makes that judgement part of consensus:

- `submit()` calls `gl.nondet.web.render` to fetch the deliverable and `gl.nondet.exec_prompt` to judge it
  against every criterion (the page is treated as untrusted data, so prompt injection inside it is ignored).
- Each validator re-fetches and re-judges independently under the **Equivalence Principle**
  (`gl.vm.run_nondet_unsafe`): the leader's verdict is accepted only if validators reach the **same pass/fail
  decision**, while at most one borderline criterion may differ in the feedback.
- Only a consensus "pass" credits the reward. Without GenLayer there is no app: the payout rule *is* the
  validators' judgement.

## How it works

| Step | In the app | Contract method |
|---|---|---|
| Post | Title, spec, 1–8 criteria, reward, duration, attempts per worker | `create_bounty` (payable) |
| Submit + evaluate | Paste an https link, press **Submit & evaluate**; validators judge it in that transaction | `submit` |
| See the verdict | ✓/✗ per criterion and the validators' summary on the card | `get_attempt`, `get_bounty` |
| Claim | **Withdraw** the credited reward (pull payout) | `get_credit`, `withdraw` |
| Refund | After the deadline, the poster can **Reclaim** an unclaimed bounty, then withdraw | `reclaim`, `withdraw` |
| Browse | All bounties, or open only | `get_bounty`, `get_open_bounties` |

There is no separate "evaluate" method: submitting *is* the evaluation, so the verdict lands in the same
transaction that the worker signs.

## Architecture

```
Browser (static Vite + TypeScript app on GitHub Pages)
  ├─ read client  ── genlayer-js readContract ──▶  studionet RPC  (no wallet needed)
  └─ write client ── genlayer-js writeContract ─▶  studionet  ──▶ AcceptanceEscrow (Python Intelligent Contract)
        signer: MetaMask (client.connect("studionet"))              ├─ web.render(url)   ┐ leader + every validator,
             or a demo key kept in localStorage                     └─ exec_prompt(...)  ┘ Equivalence Principle
```

- `src/escrow.ts` — typed wrapper over the contract (reads, writes, fee estimate, waiting for the
  `ACCEPTED` receipt). The UI and the scripted end-to-end run both use it.
- `src/main.ts` — the UI: wallet, bounty list with verdicts, create / submit / reclaim / withdraw.
- `scripts/e2e.ts` — scripted create → submit/evaluate → withdraw cycle through `src/escrow.ts`.
- No backend. Everything lives in the contract.

## Run it locally

Requires Node.js 20+.

```bash
git clone https://github.com/kashyapjii/genlayer-acceptance-escrow
cd genlayer-acceptance-escrow/app
npm install
npm run dev        # open the printed http://localhost:5173 URL
npm run build      # static build in app/dist
```

In the app, choose **MetaMask** (it adds/switches to the GenLayer Studio network) or **Demo account**
(a throwaway studionet key stored in your browser and funded with test GEN through the Studio faucet RPC).

Scripted cycle with your own throwaway studionet keys:

```bash
POSTER_KEY_FILE=poster.key WORKER_KEY_FILE=worker.key \
DELIVERABLE_URL=https://raw.githubusercontent.com/kashyapjii/genlayer-acceptance-escrow/main/app/README.md \
npm run e2e
```

## Deploy

`.github/workflows/pages.yml` builds `app/` on every push to `main` and publishes `app/dist` to the `gh-pages` branch, which GitHub Pages serves.
The build uses relative asset paths, so it works under any Pages sub-path.

## Limits

- Studionet only, test GEN only. The contract address is set in `src/escrow.ts`.
- Evaluation takes a few minutes, since several validators fetch the page and run an LLM.
- The deliverable must be a public https page with readable text (pages under 40 characters are rejected).
- The minimum bounty duration is 1 hour, so a refund cannot be shown instantly.

## License

MIT, see [LICENSE](../LICENSE).
