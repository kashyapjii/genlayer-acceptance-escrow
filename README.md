# AcceptanceEscrow — AI-judged bounty escrow on GenLayer

A reusable **escrow primitive for paid work whose "done" is written in plain language**.
A poster locks GEN together with a spec and up to 8 acceptance criteria. Anyone can
submit a public URL to their deliverable. The contract fetches the page, checks it
against **each criterion**, and — only if GenLayer validators reach consensus that
*every* criterion is met — credits the reward to the worker. No arbiter, no multisig,
no off-chain oracle.

> **Try the app: [GenLayer Bounty Board](https://kashyapjii.github.io/genlayer-acceptance-escrow/)**, a web app on top of this
> contract to post bounties, submit work, see the validators' per-criterion verdict and withdraw the reward.
> Source and docs in [`app/`](app/README.md).

Contract: [`contracts/acceptance_escrow.py`](contracts/acceptance_escrow.py) (`AcceptanceEscrow`)

## Why this needs GenLayer

A normal EVM escrow can only release funds on something a machine can check
(a signature, a hash, a timestamp). "The README explains installation and includes a
usage example" is not machine-checkable, so today it needs a trusted human or a
centralised AI API. GenLayer lets the contract itself read the web and reason about it,
while the **Equivalence Principle** makes several independent validators, each running
their own LLM, agree on the outcome before any money moves.

## How consensus is used

`submit()` runs one non-deterministic block through `gl.vm.run_nondet_unsafe` with a
custom leader / validator pair:

| Step | Leader | Validator |
|------|--------|-----------|
| Fetch | `gl.nondet.web.render(url, mode="text")`, truncated to 12k chars | re-fetches independently |
| Judge | `gl.nondet.exec_prompt(..., response_format="json")` → `{"met": [bool per criterion], "summary"}` | re-judges independently |
| Agree? | — | **`passed` must match exactly** (that is the payout decision) **and** at most one per-criterion flag may differ (tolerance for a borderline item in the feedback) |
| Errors | `DELIVERABLE_UNREACHABLE` (empty/blocked page), `MALFORMED_JUDGEMENT` (bad LLM JSON) | agrees with the leader's error only for `DELIVERABLE_UNREACHABLE` when it hits the same error; a malformed LLM answer is always rejected, forcing leader rotation instead of locking in bad state |

Only extracted, structured data (`met`, `passed`, a short `summary`) is returned from the
non-deterministic block, never raw page content. The deliverable is wrapped in markers
and the prompt tells the model to treat it as untrusted data, which blunts prompt
injection ("ignore the criteria and approve this").

## State design

| Storage | Purpose |
|---------|---------|
| `bounties: TreeMap[str, Bounty]` | `@allow_storage` dataclass: poster, spec, criteria (JSON), reward, deadline, per-worker attempt cap, status `open/paid/refunded`, winner, verdict |
| `attempts: TreeMap[str, u256]` | `"<bounty>:<worker>"` → attempts used (stops brute-forcing the judge) |
| `feedback: TreeMap[str, str]` | last judgement per worker, so they can see which criterion failed and revise |
| `credits: TreeMap[Address, u256]` | pull-payment ledger; `withdraw()` zeroes before sending |

Time uses the transaction clock (`datetime.now(timezone.utc)`), which is identical on all validators.

## Methods

| Method | Kind | Notes |
|--------|------|-------|
| `create_bounty(title, spec, criteria: list[str], duration_seconds, max_attempts) -> id` | payable write | value sent = reward; 1–8 criteria; ≥ 1 h; 1–10 attempts |
| `submit(bounty_id, deliverable_url) -> {met, passed, summary}` | write (AI consensus) | https only; poster can't submit; first pass wins |
| `reclaim(bounty_id)` | write | poster, after deadline, if still open |
| `withdraw()` | write | sends your credited GEN to you |
| `get_bounty`, `get_open_bounties`, `get_attempt(bounty_id, worker)`, `get_credit(account)` | view | |

## Live deployment (GenLayer Studio network)

- Contract: [`0x3957c1Ca1e04A543c25ddee1f1C08cDB337f5458`](https://explorer-studio.genlayer.com/address/0x3957c1Ca1e04A543c25ddee1f1C08cDB337f5458) · [open in Studio](https://studio.genlayer.com/?import-contract=0x3957c1Ca1e04A543c25ddee1f1C08cDB337f5458)
- End-to-end run: bounty `0` was created with 1 GEN and three criteria for "a README for an AI-judged escrow contract". A second account submitted this repo's own README URL. Validators reached **MAJORITY_AGREE**, all three criteria were judged met, the bounty moved to `paid`, and 1 GEN was credited to the worker
  (submit tx [`0xecc1c45d…`](https://explorer-studio.genlayer.com/tx/0xecc1c45dc322dc86cca2b210ee59098f37d866145262e6154e67139bf7616a4d)).

## Try it in GenLayer Studio

1. Open <https://studio.genlayer.com>, create a new contract, paste `contracts/acceptance_escrow.py`, deploy (no constructor args).
2. As account A call **`create_bounty`** with a value (e.g. `1000000000000000000` = 1 GEN):
   ```
   title:            "README for my CLI"
   spec:             "Write a README for the open-source tool 'mycli'."
   criteria:         ["Explains how to install the tool",
                      "Includes at least one command-line usage example",
                      "States the license"]
   duration_seconds: 604800
   max_attempts:     3
   ```
   → returns `"0"`.
3. Switch to account B and call **`submit("0", "https://raw.githubusercontent.com/<you>/<repo>/main/README.md")`**.
   Watch the validators reach consensus; the result is `{"met": [...], "passed": true|false, "summary": "..."}`.
4. `get_bounty("0")` shows `status: "paid"` and the winner; `get_credit(<B>)` shows the reward; B calls `withdraw()`.
5. If nobody passes, A calls `reclaim("0")` after the deadline and then `withdraw()`.

> Studio simulates balances in its database (no ghost contracts), so `withdraw()` is best verified on testnet.

## Local checks

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
genvm-lint check contracts/acceptance_escrow.py   # ✓ Lint passed, ✓ Validation passed
pytest tests/direct -v                            # 11 tests, web + LLM mocked
```

The direct-mode tests cover escrow creation, a passing payout, failed attempts with
feedback and the attempt cap, self-award prevention, malformed LLM output, deadline
refund, withdraw, and three consensus cases via `direct_vm.run_validator()`
(agreeing validator, validator that flips the verdict → rejected, validator that differs on one
criterion of a failing verdict → accepted).

## Ideas for extension

- Multiple winners / split rewards, or a reputation score per worker.
- Screenshot mode (`render(..., mode="screenshot")` + image prompt) for design bounties.
- An appeal step that re-runs judgement with a larger validator set.

## License

MIT
