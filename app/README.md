# GenLayer Bounty Board

**Live app:** https://kashyapjii.github.io/genlayer-acceptance-escrow/
**Contract:** [`AcceptanceEscrow`](../contracts/acceptance_escrow.py) on GenLayer studionet at
[`0x3957c1Ca1e04A543c25ddee1f1C08cDB337f5458`](https://explorer-studio.genlayer.com/address/0x3957c1Ca1e04A543c25ddee1f1C08cDB337f5458)

A bounty board where **AI validators decide whether work is accepted**. A poster locks GEN together with a
spec and up to 8 plain-language acceptance criteria. A worker submits a public link to their work. The
GenLayer Intelligent Contract fetches that page, every validator judges it against each criterion with an
LLM, and the reward is released only if the validators agree that **all** criteria are met.

![Bounty board with validator verdicts](docs/board.webp)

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
| Submit + evaluate | Put your claim token (shown on the card) on your page, paste its https link, press **Submit & evaluate**; validators check the token and judge it in that transaction | `get_claim_token`, `submit` |
| See the verdict | ✓/✗ per criterion and the validators' summary on the card | `get_attempt`, `get_bounty` |
| Claim | **Withdraw** the credited reward (pull payout) | `get_credit`, `withdraw` |
| Refund | After the deadline, the poster can **Reclaim** an unclaimed bounty, then withdraw | `reclaim`, `withdraw` |
| Browse | All bounties, or open only | `get_bounty`, `get_open_bounties` |

There is no separate "evaluate" method: submitting *is* the evaluation, so the verdict lands in the same
transaction that the worker signs.

## Verified on studionet

One full cycle was run through the live app's UI (demo account, test GEN):

| Step | Transaction |
|---|---|
| Post bounty #3 (0.05 GEN, 2 criteria) | [`0x6faadbac…6a47a`](https://explorer-studio.genlayer.com/tx/0x6faadbacd1eabd5851d28c2641fcb3876bfc26e86f6a6b4bd4380aa84196a47a) |
| Submit + AI evaluation on bounty #1 → PASSED, 3/3 criteria, paid | [`0x79867145…3bca6ce`](https://explorer-studio.genlayer.com/tx/0x79867145c213c028c8445375c80ca49deef36a6cd6420a3a47768725b3bca6ce) |
| Withdraw 1 GEN (external transfer on finalization) | [`0xae7859c5…27eee9`](https://explorer-studio.genlayer.com/tx/0xae7859c52bfc78df9cb43e2006af95fd905cb76b0bc69a73af66272f1e27eee9) |

And one through `scripts/e2e.ts` (same `src/escrow.ts` code path):

| Step | Transaction |
|---|---|
| Create bounty #2 (0.1 GEN, 3 criteria) | [`0x5f224a8d…95231c`](https://explorer-studio.genlayer.com/tx/0x5f224a8db9ebbd4113c5c5d31cd09e9a37be9c752d14fccf462316f0b195231c) |
| Submit this README → PASSED, 3/3 criteria, paid | [`0x6564fdfc…d11e60`](https://explorer-studio.genlayer.com/tx/0x6564fdfc88b4c4c57b09982224f04296871ed52a202fd22ba0c620b2f8d11e60) |
| Withdraw 1.1 GEN | [`0xf3188111…a345a3`](https://explorer-studio.genlayer.com/tx/0xf3188111ec8b7dbc509c0d722d26c49db2077a1c74139cc0c34825b217a345a3) |

![Post a bounty form](docs/post-form.webp)

## Architecture

```
Browser (static Vite + TypeScript app on GitHub Pages)
  ├─ read client  ── genlayer-js readContract ──▶  studionet RPC  (no wallet needed)
  └─ write client ── genlayer-js writeContract ─▶  studionet  ──▶ AcceptanceEscrow (Python Intelligent Contract)
        signer: MetaMask (client.connect("studionet"))              ├─ web.render(url)   ┐ leader + every validator,
             or a demo key kept in localStorage                     └─ exec_prompt(...)  ┘ Equivalence Principle
```

- `src/escrow.ts` — typed wrapper over the contract (reads, writes, fee estimate, waiting for the
  **`FINALIZED`** receipt). The UI and the scripted end-to-end run both use it.
- `src/settlement.ts` — decides success: status `FINALIZED`, consensus `MAJORITY_AGREE`/`AGREE`, execution
  `FINISHED_WITH_RETURN`. Anything else (including `ACCEPTED`) is shown as "Not settled" with the reason.
  Unit-tested in `test/settlement.test.ts` (`npm test`).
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
npm test           # settlement helper unit tests
```

In the app, choose **MetaMask** (it adds/switches to the GenLayer Studio network) or **Demo account**
(a throwaway studionet key stored in your browser and funded with test GEN through the Studio faucet RPC).

Scripted cycle with your own throwaway studionet keys (the deliverable page must contain the worker's
claim token, which the script prints; each step must finalize with agreeing consensus or the script stops):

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
- Evaluation takes a few minutes, since several validators fetch the page and run an LLM; success is only
  shown after the transaction is finalized.
- The deployed contract above predates the claim-token change; the token hint appears once the app points
  at a redeployed contract.
- The deliverable must be a public https page with readable text (pages under 40 characters are rejected).
- The minimum bounty duration is 1 hour, so a refund cannot be shown instantly.

## License

MIT, see [LICENSE](../LICENSE).
