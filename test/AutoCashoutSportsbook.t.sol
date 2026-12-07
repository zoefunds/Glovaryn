// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AutoCashoutSportsbook} from "../contracts/AutoCashoutSportsbook.sol";
import {AutoCashoutRules} from "../contracts/AutoCashoutRules.sol";
import {FootballRegistry} from "../contracts/FootballRegistry.sol";
import {HalfTimeResults} from "../contracts/HalfTimeResults.sol";
import {PeriodPrices} from "../contracts/PeriodPrices.sol";
import {Sportsbook} from "../contracts/Sportsbook.sol";
import {SportsHub} from "../contracts/SportsHub.sol";
import {ZUSD} from "../contracts/ZUSD.sol";

interface AutoCashoutVm {
    function warp(uint256) external;
    function prank(address) external;
    function expectRevert(bytes4) external;
}

contract AutoCashoutSportsbookTest {
    AutoCashoutVm private constant vm = AutoCashoutVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant PUBLISHER = address(0x100);
    address private constant SIGNER = address(0x200);
    address private constant BETTOR = address(0x300);
    address private constant OPERATOR = address(0x400);
    uint64 private constant KICKOFF = 1_800_010_800;
    AutoCashoutSportsbook private book;
    ZUSD private token;

    function setUp() public {
        vm.warp(KICKOFF - 1 hours);
        token = new ZUSD();
        FootballRegistry registry = new FootballRegistry(SIGNER, PUBLISHER);
        SportsHub fixtureReader = SportsHub(address(registry));
        book = new AutoCashoutSportsbook(fixtureReader, token, PUBLISHER, address(this),
            new HalfTimeResults(fixtureReader), new PeriodPrices());
        vm.prank(PUBLISHER);
        registry.registerFixture(0, 123, KICKOFF, 42, 77, "Home", "Away");
        _price(2e6);
        token.claim();
        token.approve(address(book), 100e6);
        book.depositReserve(100e6);
        vm.prank(BETTOR);
        token.claim();
        vm.prank(BETTOR);
        token.approve(address(book), 10e6);
        Sportsbook.Leg[] memory legs = new Sportsbook.Leg[](1);
        legs[0] = Sportsbook.Leg(1, 100, 2e6);
        vm.prank(BETTOR);
        book.placeSingles(legs, 10e6, false);
    }

    function testOnlyBettorSetsThresholdAndAnyoneCanPayBettorWhenItIsReached() public {
        vm.expectRevert(Sportsbook.Unauthorized.selector);
        vm.prank(OPERATOR);
        book.setAutoCashout(1, 12e6, false);
        vm.expectRevert(AutoCashoutSportsbook.InvalidCashoutThreshold.selector);
        vm.prank(BETTOR);
        book.setAutoCashout(1, 21e6, false);
        vm.prank(BETTOR);
        book.setAutoCashout(1, 12e6, false);

        (uint256 before, uint64 revision) = book.autoCashoutQuote(1);
        require(before == 0 && revision == 1);
        (uint256 total, uint256[] memory armed) = book.cashoutRules().active(0, 16);
        require(total == 1 && armed.length == 1 && armed[0] == 1);
        vm.expectRevert(AutoCashoutSportsbook.AutoCashoutNotReady.selector);
        book.executeAutoCashout(1, revision);

        _price(1_600_000);
        (uint256 available,) = book.autoCashoutQuote(1);
        require(available == 12_125_000);
        vm.prank(OPERATOR);
        book.executeAutoCashout(1, revision);
        (Sportsbook.Grade grade, uint256 payout) = book.currentGrade(1);
        require(grade == Sportsbook.Grade.CashedOut && payout == available);
        require(token.balanceOf(BETTOR) == 990e6 + available && token.balanceOf(OPERATOR) == 0);
        require(book.reserved() == 0 && book.freeReserve() == 110e6 - available);
        (total,) = book.cashoutRules().active(0, 0);
        require(total == 0);
        vm.expectRevert(AutoCashoutSportsbook.AutoCashoutNotReady.selector);
        book.executeAutoCashout(1, revision);
    }

    function testLossThresholdRequiresAnAvailableLiveQuote() public {
        vm.prank(BETTOR);
        book.setAutoCashout(1, 7e6, true);
        vm.warp(KICKOFF + 30 minutes);
        vm.expectRevert(AutoCashoutSportsbook.AutoCashoutNotReady.selector);
        book.executeAutoCashout(1, 1);
        vm.prank(PUBLISHER);
        book.publishLivePrices(1, KICKOFF + 30 minutes, 30 minutes, 0, 0, _offers(3e6), Sportsbook.Goals(800, 650));
        (uint256 available,) = book.autoCashoutQuote(1);
        require(available > 0 && available <= 7e6);

        vm.prank(PUBLISHER);
        book.suspendLivePrices(1, KICKOFF + 30 minutes);
        vm.expectRevert(AutoCashoutSportsbook.AutoCashoutNotReady.selector);
        book.executeAutoCashout(1, 1);
        vm.warp(KICKOFF + 30 minutes + 1);
        vm.prank(PUBLISHER);
        book.publishLivePrices(1, KICKOFF + 30 minutes + 1, 30 minutes + 1, 0, 0, _offers(3e6), Sportsbook.Goals(800, 650));
        vm.prank(OPERATOR);
        book.executeAutoCashout(1, 1);
        require(token.balanceOf(BETTOR) == 990e6 + available);
    }

    function testCancellingReplacingAndPartialCashoutInvalidateEarlierInstructions() public {
        vm.prank(BETTOR);
        book.setAutoCashout(1, 14e6, false);
        vm.prank(BETTOR);
        book.setAutoCashout(1, 0, false);
        (uint256 cancelled, uint64 revision) = book.autoCashoutQuote(1);
        require(cancelled == 0 && revision == 2);

        vm.prank(BETTOR);
        book.setAutoCashout(1, 15e6, false);
        vm.expectRevert(AutoCashoutSportsbook.AutoCashoutNotReady.selector);
        book.executeAutoCashout(1, 1);
        (uint256 amount, uint16 units) = book.cashoutQuote(1, 5000);
        vm.prank(BETTOR);
        book.cashout(1, 5000, units, amount, KICKOFF);
        (uint256 threshold,,) = book.cashoutRules().rules(1);
        require(threshold == 0);
        vm.expectRevert(AutoCashoutSportsbook.AutoCashoutNotReady.selector);
        book.executeAutoCashout(1, 3);
        require(book.reserved() == 10e6 && token.balanceOf(BETTOR) == 990e6 + amount);
    }

    function testSettingAReachedThresholdPaysInTheSameTransaction() public {
        (uint256 amount,) = book.cashoutQuote(1, 10_000);
        vm.prank(BETTOR);
        book.setAutoCashout(1, amount, false);
        require(token.balanceOf(BETTOR) == 990e6 + amount);
        (uint256 total,) = book.cashoutRules().active(0, 0);
        require(total == 0);
    }

    function testOnlyTheSportsbookCanModifyTheRuleIndex() public {
        AutoCashoutRules rules = book.cashoutRules();
        vm.expectRevert(AutoCashoutRules.Unauthorized.selector);
        rules.configure(1, 9e6, false);
        vm.expectRevert(AutoCashoutRules.Unauthorized.selector);
        rules.clear(1);
        vm.expectRevert(AutoCashoutRules.InvalidPage.selector);
        rules.active(0, 17);
    }

    function _price(uint32 odds) private {
        vm.prank(PUBLISHER);
        book.publishPrices(1, _offers(odds));
    }

    function _offers(uint32 odds) private pure returns (Sportsbook.Offer[] memory offers) {
        offers = new Sportsbook.Offer[](1);
        offers[0] = Sportsbook.Offer(100, odds);
    }
}
