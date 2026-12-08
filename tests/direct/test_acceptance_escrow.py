"""Direct-mode tests for AcceptanceEscrow (no Studio needed; web + LLM mocked)."""
import json

import pytest

CONTRACT = "contracts/acceptance_escrow.py"
REWARD = 5 * 10**18
CRITERIA = [
    "README explains how to install the CLI",
    "Includes at least one usage example",
    "Mentions the MIT license",
]
URL = "https://example.com/deliverable"


def _hex(a):
    if hasattr(a, "as_hex"):
        return a.as_hex
    from genlayer.py.types import Address
    return Address(a).as_hex


def _new_bounty(vm, deploy, poster, attempts=2):
    c = deploy(CONTRACT)
    vm.sender = poster
    vm.value = REWARD
    bid = c.create_bounty("Docs for my CLI", "Write a README for the tool", CRITERIA, 86400, attempts)
    vm.value = 0
    return c, bid


BODY = "# mycli\nInstall with pip install mycli. Example: mycli run. MIT licensed."


def _page(token=""):
    """A deliverable that meets every criterion, optionally carrying a claim token."""
    return f"{BODY}\nClaim: {token}\n" if token else BODY


def _mock_raw(vm, llm_response, page):
    vm.clear_mocks()
    vm.mock_web(r".*example\.com.*", {"status": 200, "body": page})
    vm.mock_llm(r".*strict, impartial reviewer.*", llm_response)


def _mock(vm, met, page):
    _mock_raw(vm, json.dumps({"met": met, "summary": "checked"}), page)


def _token(c, bid, who):
    return c.get_claim_token(bid, _hex(who))


def test_create_bounty_escrows_reward(direct_vm, direct_deploy, direct_alice):
    c, bid = _new_bounty(direct_vm, direct_deploy, direct_alice)
    b = c.get_bounty(bid)
    assert b["status"] == "open"
    assert b["reward"] == REWARD
    assert b["criteria"] == CRITERIA
    assert c.get_open_bounties() == [bid]


def test_create_requires_value(direct_vm, direct_deploy, direct_alice):
    c = direct_deploy(CONTRACT)
    direct_vm.sender = direct_alice
    with direct_vm.expect_revert("Reward must be > 0"):
        c.create_bounty("t", "s", CRITERIA, 86400, 2)


def test_passing_submission_pays_worker(direct_vm, direct_deploy, direct_alice, direct_bob):
    c, bid = _new_bounty(direct_vm, direct_deploy, direct_alice)
    _mock(direct_vm, [True, True, True], _page(_token(c, bid, direct_bob)))
    direct_vm.sender = direct_bob
    res = c.submit(bid, URL)
    assert res["passed"] is True
    b = c.get_bounty(bid)
    assert b["status"] == "paid"
    assert b["winner"] == _hex(direct_bob)
    assert c.get_credit(_hex(direct_bob)) == REWARD
    assert c.get_open_bounties() == []


def test_failing_submission_records_feedback_and_caps_attempts(
    direct_vm, direct_deploy, direct_alice, direct_bob
):
    c, bid = _new_bounty(direct_vm, direct_deploy, direct_alice, attempts=2)
    _mock(direct_vm, [True, False, True], _page(_token(c, bid, direct_bob)))
    direct_vm.sender = direct_bob
    assert c.submit(bid, URL)["passed"] is False
    assert c.submit(bid, URL)["passed"] is False
    att = c.get_attempt(bid, _hex(direct_bob))
    assert att["used"] == 2
    assert att["last_judgement"]["met"] == [True, False, True]
    assert c.get_bounty(bid)["status"] == "open"
    with direct_vm.expect_revert("No attempts left"):
        c.submit(bid, URL)


def test_poster_cannot_self_award(direct_vm, direct_deploy, direct_alice):
    c, bid = _new_bounty(direct_vm, direct_deploy, direct_alice)
    _mock(direct_vm, [True, True, True], _page(_token(c, bid, direct_alice)))
    with direct_vm.expect_revert("Poster cannot submit"):
        c.submit(bid, URL)


def test_malformed_llm_output_reverts(direct_vm, direct_deploy, direct_alice, direct_bob):
    c, bid = _new_bounty(direct_vm, direct_deploy, direct_alice)
    _mock(direct_vm, [True, True], _page(_token(c, bid, direct_bob)))  # wrong length
    direct_vm.sender = direct_bob
    with direct_vm.expect_revert("MALFORMED_JUDGEMENT"):
        c.submit(bid, URL)


def test_reclaim_after_deadline(direct_vm, direct_deploy, direct_alice, direct_bob):
    c, bid = _new_bounty(direct_vm, direct_deploy, direct_alice)
    with direct_vm.expect_revert("Deadline not reached"):
        c.reclaim(bid)
    direct_vm.warp("2099-01-01T00:00:00Z")
    direct_vm.sender = direct_bob
    with direct_vm.expect_revert("Only the poster can reclaim"):
        c.reclaim(bid)
    with direct_vm.expect_revert("Deadline passed"):
        c.submit(bid, URL)
    direct_vm.sender = direct_alice
    c.reclaim(bid)
    assert c.get_bounty(bid)["status"] == "refunded"
    assert c.get_credit(_hex(direct_alice)) == REWARD


def test_validator_agrees_on_same_verdict(direct_vm, direct_deploy, direct_alice, direct_bob):
    c, bid = _new_bounty(direct_vm, direct_deploy, direct_alice)
    _mock(direct_vm, [True, True, True], _page(_token(c, bid, direct_bob)))
    direct_vm.sender = direct_bob
    c.submit(bid, URL)
    assert direct_vm.run_validator() is True


def test_validator_rejects_flipped_verdict(direct_vm, direct_deploy, direct_alice, direct_bob):
    c, bid = _new_bounty(direct_vm, direct_deploy, direct_alice)
    _mock(direct_vm, [True, True, True], _page(_token(c, bid, direct_bob)))
    direct_vm.sender = direct_bob
    c.submit(bid, URL)
    _mock(direct_vm, [True, False, True], _page(_token(c, bid, direct_bob)))  # validator thinks it fails
    assert direct_vm.run_validator() is False


def test_validator_tolerates_one_borderline_criterion_on_fail(
    direct_vm, direct_deploy, direct_alice, direct_bob
):
    c, bid = _new_bounty(direct_vm, direct_deploy, direct_alice)
    _mock(direct_vm, [False, False, True], _page(_token(c, bid, direct_bob)))
    direct_vm.sender = direct_bob
    c.submit(bid, URL)
    _mock(direct_vm, [False, True, True], _page(_token(c, bid, direct_bob)))  # still a fail, one criterion differs
    assert direct_vm.run_validator() is True


def test_withdraw_zeroes_credit(direct_vm, direct_deploy, direct_alice, direct_bob):
    c, bid = _new_bounty(direct_vm, direct_deploy, direct_alice)
    _mock(direct_vm, [True, True, True], _page(_token(c, bid, direct_bob)))
    direct_vm.sender = direct_bob
    c.submit(bid, URL)
    c.withdraw()
    assert c.get_credit(_hex(direct_bob)) == 0
    with direct_vm.expect_revert("Nothing to withdraw"):
        c.withdraw()


# --------------------------------------------------------------------------
# Reviewer request 1: malformed judgements must never credit a reward.
# --------------------------------------------------------------------------
MALFORMED_LLM_RESPONSES = {
    "string_false": json.dumps({"met": ["false", "false", "false"], "summary": "x"}),
    "string_true": json.dumps({"met": ["true", "true", "true"], "summary": "x"}),
    "mixed_string": json.dumps({"met": [True, "false", True], "summary": "x"}),
    "ints_one": json.dumps({"met": [1, 1, 1], "summary": "x"}),
    "ints_zero": json.dumps({"met": [0, 0, 0], "summary": "x"}),
    "nulls": json.dumps({"met": [None, None, None], "summary": "x"}),
    "missing_met": json.dumps({"summary": "looks good"}),
    "missing_summary": json.dumps({"met": [True, True, True]}),
    "met_not_list": json.dumps({"met": "true", "summary": "x"}),
    "too_few": json.dumps({"met": [True, True], "summary": "x"}),
    "too_many": json.dumps({"met": [True, True, True, True], "summary": "x"}),
    "empty_list": json.dumps({"met": [], "summary": "x"}),
    "summary_not_str": json.dumps({"met": [True, True, True], "summary": 5}),
    "list_not_object": json.dumps([True, True, True]),
    "not_json": "APPROVED, all criteria met",
}


@pytest.mark.parametrize("case", sorted(MALFORMED_LLM_RESPONSES))
def test_malformed_judgement_never_credits_reward(
    case, direct_vm, direct_deploy, direct_alice, direct_bob
):
    c, bid = _new_bounty(direct_vm, direct_deploy, direct_alice)
    _mock_raw(direct_vm, MALFORMED_LLM_RESPONSES[case], _page(_token(c, bid, direct_bob)))
    direct_vm.sender = direct_bob
    with direct_vm.expect_revert("MALFORMED_JUDGEMENT"):
        c.submit(bid, URL)
    b = c.get_bounty(bid)
    assert b["status"] == "open"
    assert b["winner"] == ""
    assert c.get_credit(_hex(direct_bob)) == 0
    assert c.get_attempt(bid, _hex(direct_bob))["used"] == 0


def test_validator_rejects_leader_malformed_error(
    direct_vm, direct_deploy, direct_alice, direct_bob
):
    c, bid = _new_bounty(direct_vm, direct_deploy, direct_alice)
    page = _page(_token(c, bid, direct_bob))
    # A leader that raises does not leave a captured validator in direct mode, so
    # capture one from a normal (non-paying) submission, then replay a leader error.
    _mock(direct_vm, [True, False, True], page)
    direct_vm.sender = direct_bob
    c.submit(bid, URL)
    # Even a validator that reproduces the same malformed answer must not agree.
    _mock_raw(direct_vm, MALFORMED_LLM_RESPONSES["string_false"], page)
    assert direct_vm.run_validator(leader_error=Exception("MALFORMED_JUDGEMENT")) is False


@pytest.mark.parametrize(
    "bad_leader",
    [
        {"met": ["false", "false", "false"], "passed": True, "summary": "x"},
        {"met": ["true", "true", "true"], "passed": True, "summary": "x"},
        {"met": [1, 1, 1], "passed": True, "summary": "x"},
        {"met": [None, None, None], "passed": True, "summary": "x"},
        {"met": [True, True], "passed": True, "summary": "x"},
        {"met": [True, False, True], "passed": True, "summary": "x"},  # passed != all(met)
        {"met": [True, True, True], "passed": "true", "summary": "x"},
        {"met": [True, True, True], "summary": "x"},  # missing key
        {"met": [True, True, True], "passed": True, "summary": "x", "extra": 1},
    ],
    ids=[
        "str_false", "str_true", "ints", "nulls", "wrong_count",
        "passed_inconsistent", "passed_str", "missing_passed", "extra_key",
    ],
)
def test_validator_rejects_malformed_leader_payload(
    bad_leader, direct_vm, direct_deploy, direct_alice, direct_bob
):
    c, bid = _new_bounty(direct_vm, direct_deploy, direct_alice)
    _mock(direct_vm, [True, True, True], _page(_token(c, bid, direct_bob)))
    direct_vm.sender = direct_bob
    c.submit(bid, URL)
    # The validator itself would judge "pass", but a malformed leader payload is rejected.
    assert direct_vm.run_validator(leader_result=bad_leader) is False


# --------------------------------------------------------------------------
# Reviewer request 2: deliverable bound to the submitting worker + bounty.
# --------------------------------------------------------------------------
def test_claim_token_is_deterministic_and_unique(
    direct_vm, direct_deploy, direct_alice, direct_bob, direct_charlie
):
    c, bid = _new_bounty(direct_vm, direct_deploy, direct_alice)
    direct_vm.sender = direct_alice
    direct_vm.value = REWARD
    bid2 = c.create_bounty("Second", "Another task", CRITERIA, 86400, 2)
    direct_vm.value = 0
    t_bob = _token(c, bid, direct_bob)
    assert t_bob == _token(c, bid, direct_bob)
    assert t_bob.startswith("GLBOUNTY-") and len(t_bob) == len("GLBOUNTY-") + 24
    assert t_bob != _token(c, bid, direct_charlie)
    assert t_bob != _token(c, bid2, direct_bob)
    with direct_vm.expect_revert("Unknown bounty"):
        c.get_claim_token("99", _hex(direct_bob))


def test_unrelated_page_without_token_does_not_pay(
    direct_vm, direct_deploy, direct_alice, direct_bob
):
    c, bid = _new_bounty(direct_vm, direct_deploy, direct_alice)
    # Page meets every criterion and the LLM would say pass, but it carries no token.
    _mock(direct_vm, [True, True, True], _page())
    direct_vm.sender = direct_bob
    with direct_vm.expect_revert("CLAIM_TOKEN_MISSING"):
        c.submit(bid, URL)
    assert c.get_bounty(bid)["status"] == "open"
    assert c.get_credit(_hex(direct_bob)) == 0


def test_page_with_another_workers_token_does_not_pay(
    direct_vm, direct_deploy, direct_alice, direct_bob, direct_charlie
):
    c, bid = _new_bounty(direct_vm, direct_deploy, direct_alice)
    # Bob's qualifying page (carries Bob's token) submitted by Charlie.
    _mock(direct_vm, [True, True, True], _page(_token(c, bid, direct_bob)))
    direct_vm.sender = direct_charlie
    with direct_vm.expect_revert("CLAIM_TOKEN_MISSING"):
        c.submit(bid, URL)
    assert c.get_bounty(bid)["status"] == "open"
    assert c.get_credit(_hex(direct_charlie)) == 0
    # Bob, the actual author, can still win with the same page.
    direct_vm.sender = direct_bob
    assert c.submit(bid, URL)["passed"] is True
    assert c.get_bounty(bid)["winner"] == _hex(direct_bob)


def test_token_for_other_bounty_does_not_pay(
    direct_vm, direct_deploy, direct_alice, direct_bob
):
    c, bid = _new_bounty(direct_vm, direct_deploy, direct_alice)
    direct_vm.sender = direct_alice
    direct_vm.value = REWARD
    bid2 = c.create_bounty("Second", "Another task", CRITERIA, 86400, 2)
    direct_vm.value = 0
    _mock(direct_vm, [True, True, True], _page(_token(c, bid, direct_bob)))
    direct_vm.sender = direct_bob
    with direct_vm.expect_revert("CLAIM_TOKEN_MISSING"):
        c.submit(bid2, URL)
    assert c.get_credit(_hex(direct_bob)) == 0


def test_prompt_names_bounty_and_worker(direct_vm, direct_deploy, direct_alice, direct_bob):
    c, bid = _new_bounty(direct_vm, direct_deploy, direct_alice)
    tok = _token(c, bid, direct_bob)
    direct_vm.clear_mocks()
    direct_vm.mock_web(r".*example\.com.*", {"status": 200, "body": _page(tok)})
    # Only a prompt that names this bounty, this worker and this token gets an answer.
    pattern = (
        rf"(?s).*BOUNTY ID: {bid}\b.*SUBMITTING WORKER: {_hex(direct_bob)}.*{tok}.*"
    )
    direct_vm.mock_llm(pattern, json.dumps({"met": [True, True, True], "summary": "ok"}))
    direct_vm.sender = direct_bob
    assert c.submit(bid, URL)["passed"] is True


def test_validator_rejects_when_its_fetch_lacks_token(
    direct_vm, direct_deploy, direct_alice, direct_bob
):
    c, bid = _new_bounty(direct_vm, direct_deploy, direct_alice)
    _mock(direct_vm, [True, True, True], _page(_token(c, bid, direct_bob)))
    direct_vm.sender = direct_bob
    c.submit(bid, URL)
    # Validator fetches a page without the token (e.g. leader saw a different page).
    _mock(direct_vm, [True, True, True], _page())
    assert direct_vm.run_validator() is False


def test_validator_agrees_on_missing_token_error(
    direct_vm, direct_deploy, direct_alice, direct_bob
):
    c, bid = _new_bounty(direct_vm, direct_deploy, direct_alice)
    # Capture a validator from a normal non-paying submission (see note above).
    _mock(direct_vm, [True, False, True], _page(_token(c, bid, direct_bob)))
    direct_vm.sender = direct_bob
    c.submit(bid, URL)
    # Validator's own fetch also lacks the token -> it agrees with the leader's error.
    _mock(direct_vm, [True, True, True], _page())
    assert direct_vm.run_validator(leader_error=Exception("CLAIM_TOKEN_MISSING")) is True
    # ...but not when the validator's own fetch does carry the token.
    _mock(direct_vm, [True, True, True], _page(_token(c, bid, direct_bob)))
    assert direct_vm.run_validator(leader_error=Exception("CLAIM_TOKEN_MISSING")) is False
