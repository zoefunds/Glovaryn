// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {HalfTimeResults} from "../contracts/HalfTimeResults.sol";
import {SportsHub} from "../contracts/SportsHub.sol";
import {ZUSD} from "../contracts/ZUSD.sol";

interface HalfTimeVm {
    function warp(uint256) external;
    function prank(address) external;
    function expectRevert(bytes4) external;
}

contract HalfTimeResultsTest {
    HalfTimeVm private constant vm = HalfTimeVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant REGISTRAR = address(0x100);
    address private constant SIGNER = address(0x200);
    uint64 private constant KICKOFF = 1_800_010_800;
    bytes32 private constant FIRST_HALF = keccak256("half-time-studio-transaction");
    bytes32 private constant REGULATION = keccak256("full-time-studio-transaction");

    SportsHub private sports;
    HalfTimeResults private results;
    uint256 private fixture;
    uint256 private other;
    bytes32 private fixtureRules;
    bytes32 private otherRules;

    function setUp() public {
        vm.warp(KICKOFF - 2 hours);
        sports = new SportsHub(IERC20(address(new ZUSD())), SIGNER, REGISTRAR);
        results = new HalfTimeResults(sports);
        vm.prank(REGISTRAR);
        fixture = sports.registerFixture(0, 1, KICKOFF, 42, 77, "Home FC", "Away FC");
        vm.prank(REGISTRAR);
        other = sports.registerFixture(0, 2, KICKOFF, 42, 77, "Home FC", "Away FC");
        fixtureRules = sports.fixtureHash(fixture);
        otherRules = sports.fixtureHash(other);
        vm.warp(KICKOFF + 90 minutes);
    }

    function testStoresScoreAgainstCertifiedRegulationAndStopsReplay() public {
        _certifyRegulation(fixture, SportsHub.Result.Complete, 2, 1, REGULATION);
        _certifyHalfTime(fixture, 0, 0, 2, 1, FIRST_HALF);
        (bytes32 source, uint8 home, uint8 away) = results.scores(fixture);
        require(source == FIRST_HALF && home == 0 && away == 0);
        require(results.usedResolution(FIRST_HALF));

        bytes32 newSource = keccak256("different-half-time-studio-transaction");
        vm.expectRevert(HalfTimeResults.AlreadyCertified.selector);
        _certifyHalfTime(fixture, 1, 1, 2, 1, newSource);
        _certifyRegulation(other, SportsHub.Result.Complete, 2, 1, keccak256("another-regulation-score"));
        vm.expectRevert(HalfTimeResults.InvalidDecision.selector);
        _certifyHalfTime(other, 0, 0, 2, 1, FIRST_HALF);
    }

    function testRequiresRelayAndMatchingFixtureAndScore() public {
        vm.expectRevert(HalfTimeResults.Unauthorized.selector);
        results.certify(fixture, fixtureRules, 1, 0, 2, 1, FIRST_HALF);
        vm.expectRevert(HalfTimeResults.InvalidDecision.selector);
        _certifyHalfTime(fixture, 1, 0, 2, 1, FIRST_HALF);

        _certifyRegulation(fixture, SportsHub.Result.Complete, 2, 1, REGULATION);
        vm.expectRevert(HalfTimeResults.InvalidDecision.selector);
        vm.prank(SIGNER);
        results.certify(fixture, otherRules, 1, 0, 2, 1, FIRST_HALF);
        vm.expectRevert(HalfTimeResults.InvalidDecision.selector);
        _certifyHalfTime(fixture, 1, 0, 1, 1, FIRST_HALF);
        vm.expectRevert(HalfTimeResults.InvalidDecision.selector);
        _certifyHalfTime(fixture, 3, 0, 2, 1, FIRST_HALF);
        vm.expectRevert(HalfTimeResults.InvalidDecision.selector);
        _certifyHalfTime(fixture, 1, 0, 2, 1, REGULATION);
    }

    function testVoidedAndExpiredFixturesCannotReceiveAHalfTimeScore() public {
        _certifyRegulation(fixture, SportsHub.Result.Void, 0, 0, REGULATION);
        vm.expectRevert(HalfTimeResults.InvalidDecision.selector);
        _certifyHalfTime(fixture, 0, 0, 0, 0, FIRST_HALF);

        _certifyRegulation(other, SportsHub.Result.Complete, 2, 1, keccak256("completed-regulation-score"));
        vm.warp(KICKOFF + 7 days);
        vm.expectRevert(HalfTimeResults.WrongSettlementWindow.selector);
        _certifyHalfTime(other, 0, 0, 2, 1, FIRST_HALF);
    }

    function _certifyRegulation(uint256 id, SportsHub.Result outcome, uint8 home, uint8 away, bytes32 source) private {
        bytes32 rules = sports.fixtureHash(id);
        vm.prank(SIGNER);
        sports.certifyFixture(id, rules, outcome, home, away, source);
    }

    function _certifyHalfTime(uint256 id, uint8 homeHalf, uint8 awayHalf, uint8 home, uint8 away, bytes32 source) private {
        vm.prank(SIGNER);
        results.certify(id, id == fixture ? fixtureRules : otherRules, homeHalf, awayHalf, home, away, source);
    }
}
