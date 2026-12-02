"""Direct-mode tests for AcceptanceEscrow (no Studio needed; web + LLM mocked)."""
import json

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


def _mock(vm, met, page="# mycli\nInstall with pip install mycli. Example: mycli run. MIT licensed."):
    vm.clear_mocks()
    vm.mock_web(r".*example\.com.*", {"status": 200, "body": page})
    vm.mock_llm(r".*strict, impartial reviewer.*", json.dumps({"met": met, "summary": "checked"}))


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
    _mock(direct_vm, [True, True, True])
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
    _mock(direct_vm, [True, False, True])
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
    _mock(direct_vm, [True, True, True])
    with direct_vm.expect_revert("Poster cannot submit"):
        c.submit(bid, URL)


def test_malformed_llm_output_reverts(direct_vm, direct_deploy, direct_alice, direct_bob):
    c, bid = _new_bounty(direct_vm, direct_deploy, direct_alice)
    _mock(direct_vm, [True, True])  # wrong length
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
    _mock(direct_vm, [True, True, True])
    direct_vm.sender = direct_bob
    c.submit(bid, URL)
    assert direct_vm.run_validator() is True


def test_validator_rejects_flipped_verdict(direct_vm, direct_deploy, direct_alice, direct_bob):
    c, bid = _new_bounty(direct_vm, direct_deploy, direct_alice)
    _mock(direct_vm, [True, True, True])
    direct_vm.sender = direct_bob
    c.submit(bid, URL)
    _mock(direct_vm, [True, False, True])  # a validator that thinks it fails
    assert direct_vm.run_validator() is False


def test_validator_tolerates_one_borderline_criterion_on_fail(
    direct_vm, direct_deploy, direct_alice, direct_bob
):
    c, bid = _new_bounty(direct_vm, direct_deploy, direct_alice)
    _mock(direct_vm, [False, False, True])
    direct_vm.sender = direct_bob
    c.submit(bid, URL)
    _mock(direct_vm, [False, True, True])  # still a fail, one criterion differs
    assert direct_vm.run_validator() is True


def test_withdraw_zeroes_credit(direct_vm, direct_deploy, direct_alice, direct_bob):
    c, bid = _new_bounty(direct_vm, direct_deploy, direct_alice)
    _mock(direct_vm, [True, True, True])
    direct_vm.sender = direct_bob
    c.submit(bid, URL)
    c.withdraw()
    assert c.get_credit(_hex(direct_bob)) == 0
    with direct_vm.expect_revert("Nothing to withdraw"):
        c.withdraw()
