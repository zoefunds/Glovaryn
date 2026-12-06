// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {FootballRules} from "../contracts/FootballRules.sol";
import {PoolLedger} from "../contracts/PoolLedger.sol";
import {SportsHub} from "../contracts/SportsHub.sol";
import {ZUSD} from "../contracts/ZUSD.sol";

interface Vm {
    function warp(uint256) external;
    function prank(address) external;
    function expectRevert(bytes4) external;
    function expectRevert(bytes calldata) external;
}

contract SportsHubTest {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant REGISTRAR = address(0x100);
    address private constant SIGNER = address(0x200);
    address private constant ALICE = address(0x300);
    address private constant BOB = address(0x400);
    address private constant CAM = address(0x500);
    bytes32 private constant SOURCE_TX = keccak256("GENLAYER_FINALIZED");
    uint64 private constant KICKOFF = 1_800_010_800;

    ZUSD private token;
    SportsHub private sports;
    uint256 private fixtureId;

    function setUp() public {
        vm.warp(KICKOFF - 2 hours);
        token = new ZUSD();
        sports = new SportsHub(IERC20(address(token)), SIGNER, REGISTRAR);
        vm.prank(REGISTRAR);
        fixtureId = sports.registerFixture(0, 9342, KICKOFF, 42, 77, "Home FC", "Away FC");
    }

    function testFaucetCooldownBoundary() public {
        vm.prank(ALICE);
        token.claim();
        require(token.balanceOf(ALICE) == 1_000e6);
        uint256 next = token.nextClaimAt(ALICE);
        vm.warp(next - 1);
        vm.expectRevert(abi.encodeWithSelector(ZUSD.FaucetCoolingDown.selector, next));
        vm.prank(ALICE);
        token.claim();
        vm.warp(next);
        vm.prank(ALICE);
        token.claim();
        require(token.balanceOf(ALICE) == 2_000e6);
    }

    function testComboSettlementAndDustSweep() public {
        uint16[] memory legs = new uint16[](3);
        legs[0] = 100;
        legs[1] = 203;
        legs[2] = 300;
        uint256 marketId = sports.createOffer(fixtureId, legs);
        _stake(ALICE, marketId, true, 2e6);
        _stake(BOB, marketId, true, 3e6);
        _stake(CAM, marketId, false, 1e6 + 1);
        require(sports.market(marketId).participants == 3 && sports.positionCount(ALICE) == 1);
        require(sports.claimable(marketId, ALICE) == 0);

        bytes32 rules = sports.fixtureHash(fixtureId);
        vm.warp(KICKOFF + 90 minutes - 1);
        vm.expectRevert(PoolLedger.WrongSettlementWindow.selector);
        vm.prank(SIGNER);
        sports.certifyFixture(fixtureId, rules, SportsHub.Result.Complete, 2, 1, SOURCE_TX);
        vm.warp(KICKOFF + 90 minutes);
        _certify(SportsHub.Result.Complete, 2, 1);
        sports.applyResult(marketId);
        require(sports.market(marketId).outcome == PoolLedger.Outcome.Yes);
        require(sports.claimable(marketId, ALICE) == 2_400_000);
        vm.prank(ALICE);
        sports.redeem(marketId);
        require(sports.claimable(marketId, BOB) == 3_600_001);
        vm.prank(BOB);
        sports.redeem(marketId);
        require(sports.claimable(marketId, CAM) == 0 && token.balanceOf(address(sports)) == 0);
        vm.expectRevert(PoolLedger.NothingToRedeem.selector);
        vm.prank(ALICE);
        sports.redeem(marketId);
    }

    function testRegistryAndSettlementAuthorization() public {
        vm.expectRevert(PoolLedger.Unauthorized.selector);
        sports.registerFixture(0, 9343, KICKOFF, 42, 77, "Home FC", "Away FC");
        vm.expectRevert(abi.encodeWithSelector(PoolLedger.AlreadyExists.selector, fixtureId));
        vm.prank(REGISTRAR);
        sports.registerFixture(0, 9342, KICKOFF, 42, 77, "Home FC", "Away FC");

        bytes32 rules = sports.fixtureHash(fixtureId);
        vm.expectRevert(PoolLedger.WrongSettlementWindow.selector);
        vm.prank(SIGNER);
        sports.certifyFixture(fixtureId, rules, SportsHub.Result.Complete, 2, 1, SOURCE_TX);
        vm.warp(KICKOFF + 2 hours);
        vm.expectRevert(PoolLedger.Unauthorized.selector);
        sports.certifyFixture(fixtureId, rules, SportsHub.Result.Complete, 2, 1, SOURCE_TX);
        vm.expectRevert(PoolLedger.InvalidDecision.selector);
        vm.prank(SIGNER);
        sports.certifyFixture(fixtureId, bytes32(0), SportsHub.Result.Complete, 2, 1, SOURCE_TX);
        _certify(SportsHub.Result.Complete, 2, 1);
        vm.expectRevert(PoolLedger.MarketSettled.selector);
        vm.prank(SIGNER);
        sports.certifyFixture(fixtureId, rules, SportsHub.Result.Complete, 3, 1, SOURCE_TX);
    }

    function testCatalogAllowsNewCompetitionIdsAndRejectsUnknownOnes() public {
        uint8 count = sports.COMPETITION_COUNT();
        vm.prank(REGISTRAR);
        uint256 euroCup = sports.registerFixture(10, 9344, KICKOFF, 42, 77, "Home FC", "Away FC");
        require(sports.fixture(euroCup).league == 10);
        vm.prank(REGISTRAR);
        uint256 last = sports.registerFixture(count - 1, 9344, KICKOFF, 42, 77, "Home FC", "Away FC");
        require(sports.fixtureHash(last) != sports.fixtureHash(euroCup));
        vm.expectRevert(SportsHub.InvalidFixture.selector);
        vm.prank(REGISTRAR);
        sports.registerFixture(count, 9344, KICKOFF, 42, 77, "Home FC", "Away FC");
    }

    function testRejectedContradictionAndDuplicate() public {
        uint16[] memory legs = new uint16[](2);
        legs[0] = 211; // Under 0.5 goals
        legs[1] = 300; // Both teams to score
        vm.expectRevert(FootballRules.InvalidSelection.selector);
        sports.createOffer(fixtureId, legs);
        legs[0] = 100;
        sports.createOffer(fixtureId, legs);
        vm.expectRevert(abi.encodeWithSelector(PoolLedger.AlreadyExists.selector, 1));
        sports.createOffer(fixtureId, legs);
    }

    function testApprovalCloseAndVoidRefund() public {
        uint256 id = _offer(300);
        vm.prank(ALICE);
        token.claim();
        vm.expectRevert(abi.encodeWithSignature("ERC20InsufficientAllowance(address,uint256,uint256)", address(sports), 0, 2e6));
        vm.prank(ALICE);
        sports.stake(id, true, 2e6);
        require(sports.positionCount(ALICE) == 0);
        vm.prank(ALICE);
        token.approve(address(sports), 2e6);
        vm.prank(ALICE);
        sports.stake(id, true, 2e6);
        vm.warp(KICKOFF - 5 minutes);
        vm.expectRevert(PoolLedger.MarketClosed.selector);
        sports.stake(id, false, 1e6);
        vm.warp(KICKOFF + 2 hours);
        _certify(SportsHub.Result.Void, 0, 0);
        sports.applyResult(id);
        require(sports.claimable(id, ALICE) == 2e6);
        vm.prank(ALICE);
        sports.redeem(id);
        require(token.balanceOf(ALICE) == 1_000e6);
    }

    function testTimeoutAtExactBoundary() public {
        uint256 id = _offer(101);
        _stake(ALICE, id, true, 3e6);
        vm.warp(KICKOFF + 7 days - 1);
        vm.expectRevert(PoolLedger.WrongSettlementWindow.selector);
        sports.applyResult(id);
        vm.warp(KICKOFF + 7 days);
        bytes32 rules = sports.fixtureHash(fixtureId);
        vm.expectRevert(PoolLedger.WrongSettlementWindow.selector);
        vm.prank(SIGNER);
        sports.certifyFixture(fixtureId, rules, SportsHub.Result.Complete, 0, 0, SOURCE_TX);
        sports.applyResult(id);
        require(sports.claimable(id, ALICE) == 3e6);
    }

    function testOneCertifiedScoreSettlesAllOffersAndBatchRetries() public {
        uint256 total = _offer(203);
        uint256 score = _offer(421);
        uint256 draw = _offer(101);
        _stake(ALICE, total, true, 1e6);
        _stake(BOB, score, true, 1e6);
        _stake(CAM, draw, true, 1e6);

        vm.warp(KICKOFF + 2 hours);
        _certify(SportsHub.Result.Complete, 2, 1);
        uint256[] memory ids = new uint256[](3);
        ids[0] = total;
        ids[1] = score;
        ids[2] = draw;
        sports.applyResults(ids);
        sports.applyResults(ids);
        require(sports.market(total).outcome == PoolLedger.Outcome.Yes);
        require(sports.market(score).outcome == PoolLedger.Outcome.Yes);
        require(sports.market(draw).outcome == PoolLedger.Outcome.Refund);
        require(sports.market(total).resolutionTx == sports.market(score).resolutionTx);
    }

    function _offer(uint16 leg) private returns (uint256) {
        uint16[] memory legs = new uint16[](1);
        legs[0] = leg;
        return sports.createOffer(fixtureId, legs);
    }

    function _stake(address wallet, uint256 id, bool yes, uint256 amount) private {
        vm.prank(wallet);
        token.claim();
        vm.prank(wallet);
        token.approve(address(sports), amount);
        vm.prank(wallet);
        sports.stake(id, yes, amount);
    }

    function _certify(SportsHub.Result result, uint8 home, uint8 away) private {
        bytes32 rules = sports.fixtureHash(fixtureId);
        vm.prank(SIGNER);
        sports.certifyFixture(fixtureId, rules, result, home, away, SOURCE_TX);
    }
}
