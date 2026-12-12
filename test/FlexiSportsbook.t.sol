// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {FlexiPayout} from "../contracts/FlexiPayout.sol";
import {FlexiSportsbook} from "../contracts/FlexiSportsbook.sol";
import {FootballRegistry} from "../contracts/FootballRegistry.sol";
import {HalfTimeResults} from "../contracts/HalfTimeResults.sol";
import {PeriodPrices} from "../contracts/PeriodPrices.sol";
import {Sportsbook} from "../contracts/Sportsbook.sol";
import {SportsHub} from "../contracts/SportsHub.sol";
import {ZUSD} from "../contracts/ZUSD.sol";

interface FlexiVm {
    function warp(uint256) external;
    function prank(address) external;
    function expectRevert(bytes4) external;
    function expectRevert(bytes calldata) external;
}

contract FlexiSportsbookTest {
    FlexiVm private constant vm = FlexiVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint64 private constant KICKOFF = 1_800_010_800;
    address private constant PUBLISHER = address(0x100);
    address private constant SIGNER = address(0x200);
    address private constant BETTOR = address(0x300);
    FlexiSportsbook private book;
    FootballRegistry private registry;
    ZUSD private token;

    function setUp() public {
        vm.warp(KICKOFF - 1 hours);
        token = new ZUSD();
        registry = new FootballRegistry(SIGNER, PUBLISHER);
        SportsHub fixtureReader = SportsHub(address(registry));
        book = new FlexiSportsbook(fixtureReader, token, PUBLISHER, address(this),
            new HalfTimeResults(fixtureReader), new PeriodPrices());
        for (uint64 id = 1; id <= 3; ++id) {
            vm.prank(PUBLISHER);
            registry.registerFixture(0, 120 + id, KICKOFF, 42, 77, "Home", "Away");
            _price(id, 2e6);
        }
        token.claim();
        token.approve(address(book), 100e6);
        book.depositReserve(100e6);
        vm.prank(BETTOR);
        token.claim();
        vm.prank(BETTOR);
        token.approve(address(book), 100e6);
    }

    function testTwoWinsPayTheLockedReturnEvenWithOneMatchPending() public {
        _place();
        require(book.flexiRequired(1) == 2 && book.reserved() == 20e6 && book.freeReserve() == 90e6);
        vm.warp(KICKOFF + 2 hours);
        _result(1, true);
        _grade(Sportsbook.Grade.Pending, 0);
        _result(2, true);
        _grade(Sportsbook.Grade.Won, 20e6);
        book.settle(1);
        require(token.balanceOf(BETTOR) == 1010e6 && book.reserved() == 0);
        _result(3, true);
        _grade(Sportsbook.Grade.Won, 20e6);
    }

    function testLosingFlexiPaysZeroAndStakeBecomesFreeReserve() public {
        _place();
        vm.warp(KICKOFF + 2 hours);
        _result(1, false);
        _result(2, false);
        _grade(Sportsbook.Grade.Lost, 0);
        book.settle(1);
        require(token.balanceOf(BETTOR) == 990e6 && book.freeReserve() == 110e6 && book.reserved() == 0);
    }

    function testVoidsRepriceOnlyWhenNeededToReachThreshold() public {
        _place();
        vm.warp(KICKOFF + 2 hours);
        _result(1, false);
        _result(2, true);
        _void(3);
        _grade(Sportsbook.Grade.Won, 13_333_333);
        book.settle(1);
        require(token.balanceOf(BETTOR) == 1_003_333_333);
    }

    function testAllVoidLegsReturnTheOriginalStake() public {
        _place();
        vm.warp(KICKOFF + 2 hours);
        for (uint64 id = 1; id <= 3; ++id) _void(id);
        _grade(Sportsbook.Grade.Void, 10e6);
        book.settle(1);
        require(token.balanceOf(BETTOR) == 1000e6 && book.freeReserve() == 100e6);
    }

    function testInvalidThresholdDuplicateFixtureChangedOddsAndReserveRevertBeforeDebit() public {
        Sportsbook.Leg[] memory legs = _legs();
        vm.expectRevert(FlexiPayout.InvalidSlip.selector);
        vm.prank(BETTOR);
        book.placeFlexi(legs, 3, 10e6, 20e6);
        vm.expectRevert(abi.encodeWithSelector(FlexiSportsbook.FlexiQuoteChanged.selector, 20e6));
        vm.prank(BETTOR);
        book.placeFlexi(legs, 2, 10e6, 19e6);
        book.withdrawReserve(1);
        vm.expectRevert(abi.encodeWithSelector(Sportsbook.InsufficientReserve.selector, 200e6, 200e6 - 1));
        vm.prank(BETTOR);
        book.placeFlexi(legs, 2, 100e6, 200e6);
        legs[2] = legs[1];
        vm.expectRevert(Sportsbook.InvalidSlip.selector);
        vm.prank(BETTOR);
        book.placeFlexi(legs, 2, 10e6, 20e6);
        _price(1, 3e6);
        vm.expectRevert(abi.encodeWithSelector(Sportsbook.PriceChanged.selector, uint64(1), uint16(100)));
        vm.prank(BETTOR);
        book.placeFlexi(_legs(), 2, 10e6, 20e6);
        require(token.balanceOf(BETTOR) == 1000e6 && book.betCount() == 0);
    }

    function testCashoutPreservesTheUnretiredShareAndEditIsRejected() public {
        _place();
        (uint256 payout, uint16 units) = book.cashoutQuote(1, 5_000);
        require(payout == 4_850_000 && units == 5_000);
        vm.expectRevert(Sportsbook.CashoutUnavailable.selector);
        vm.prank(BETTOR);
        book.editBet(1, _legs(), 10e6, 10_000, 1, KICKOFF);
        vm.prank(BETTOR);
        book.cashout(1, 5_000, units, payout, KICKOFF);
        require(book.reserved() == 10e6 && token.balanceOf(BETTOR) == 994_850_000);
        vm.warp(KICKOFF + 2 hours);
        _result(1, true);
        _result(2, true);
        _grade(Sportsbook.Grade.Won, 10e6);
        book.settle(1);
        require(token.balanceOf(BETTOR) == 1_004_850_000);
    }

    function _legs() private pure returns (Sportsbook.Leg[] memory legs) {
        legs = new Sportsbook.Leg[](3);
        for (uint64 id = 1; id <= 3; ++id) legs[id - 1] = Sportsbook.Leg(id, 100, 2e6);
    }

    function _place() private {
        vm.prank(BETTOR);
        book.placeFlexi(_legs(), 2, 10e6, 20e6);
    }

    function _price(uint64 id, uint32 odds) private {
        Sportsbook.Offer[] memory offers = new Sportsbook.Offer[](1);
        offers[0] = Sportsbook.Offer(100, odds);
        vm.prank(PUBLISHER);
        book.publishPrices(id, offers);
    }

    function _result(uint64 id, bool won) private {
        bytes32 fixtureHash = registry.fixtureHash(id);
        vm.prank(SIGNER);
        registry.certifyFixture(id, fixtureHash, FootballRegistry.Result.Complete, won ? 2 : 0, 1, bytes32(uint256(id)));
    }

    function _void(uint64 id) private {
        bytes32 fixtureHash = registry.fixtureHash(id);
        vm.prank(SIGNER);
        registry.certifyFixture(id, fixtureHash, FootballRegistry.Result.Void, 0, 0, bytes32(uint256(id)));
    }

    function _grade(Sportsbook.Grade want, uint256 amount) private view {
        (Sportsbook.Grade grade, uint256 payout) = book.currentGrade(1);
        require(grade == want && payout == amount);
    }
}
