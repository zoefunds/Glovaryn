// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {HalfTimeResults} from "../contracts/HalfTimeResults.sol";
import {PeriodPrices} from "../contracts/PeriodPrices.sol";
import {PeriodSportsbook} from "../contracts/PeriodSportsbook.sol";
import {Sportsbook} from "../contracts/Sportsbook.sol";
import {SportsHub} from "../contracts/SportsHub.sol";
import {ZUSD} from "../contracts/ZUSD.sol";

interface PeriodVm {
    function warp(uint256) external;
    function prank(address) external;
    function expectRevert(bytes4) external;
}

contract PeriodSportsbookTest {
    PeriodVm private constant vm = PeriodVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant PUBLISHER = address(0x100);
    address private constant SIGNER = address(0x200);
    address private constant BETTOR = address(0x300);
    uint64 private constant KICKOFF = 1_800_010_800;
    bytes32 private constant REGULATION_TX = keccak256("period-regulation-verdict");
    bytes32 private constant HALF_TIME_TX = keccak256("period-half-time-verdict");

    ZUSD private token;
    SportsHub private sports;
    HalfTimeResults private results;
    PeriodSportsbook private book;
    PeriodPrices private prices;
    uint64 private fixture;
    bytes32 private rules;

    function setUp() public {
        vm.warp(KICKOFF - 2 hours);
        token = new ZUSD();
        sports = new SportsHub(token, SIGNER, PUBLISHER);
        results = new HalfTimeResults(sports);
        prices = new PeriodPrices();
        book = new PeriodSportsbook(sports, token, PUBLISHER, address(this), results, prices);
        vm.prank(PUBLISHER);
        fixture = uint64(sports.registerFixture(0, 1, KICKOFF, 42, 77, "Home FC", "Away FC"));
        rules = sports.fixtureHash(fixture);

        Sportsbook.Offer[] memory offers = new Sportsbook.Offer[](6);
        offers[0] = Sportsbook.Offer(100, 2_000_000);
        offers[1] = Sportsbook.Offer(211, 8_000_000);
        offers[2] = Sportsbook.Offer(800, 3_000_000);
        offers[3] = Sportsbook.Offer(801, 2_000_000);
        offers[4] = Sportsbook.Offer(901, 2_000_000);
        offers[5] = Sportsbook.Offer(911, 2_000_000);
        vm.prank(PUBLISHER);
        book.publishModeledPrices(fixture, offers, Sportsbook.Goals(1400, 1100));

        token.claim();
        token.approve(address(book), 1_000e6);
        book.depositReserve(1_000e6);
        vm.prank(BETTOR);
        token.claim();
        vm.prank(BETTOR);
        token.approve(address(book), type(uint256).max);
    }

    function testCorrelatedMultipleAndFirstHalfSingleUseBothEvidenceRecords() public {
        uint16[] memory picks = new uint16[](2);
        picks[0] = 211;
        picks[1] = 800;
        require(book.matchQuote(fixture, picks) == 0, "impossible combination must have no price");
        picks[0] = 100;
        picks[1] = 801;
        uint32 odds = book.matchQuote(fixture, picks);
        require(odds > 2e6 && odds != 4e6, "mixed-period group must have its own odds");

        Sportsbook.MatchGroup[] memory groups = new Sportsbook.MatchGroup[](1);
        groups[0] = Sportsbook.MatchGroup(fixture, picks, odds);
        vm.prank(BETTOR);
        uint256 multiple = book.placeGroupedMultiple(groups, 10e6);
        uint256 single = _placeSingle(800, 3e6);
        _completeRegulation();
        _assertGrade(multiple, Sportsbook.Grade.Pending, 0);
        _assertGrade(single, Sportsbook.Grade.Pending, 0);

        vm.prank(SIGNER);
        results.certify(fixture, rules, 0, 0, 2, 1, HALF_TIME_TX);
        _assertGrade(multiple, Sportsbook.Grade.Won, uint256(odds) * 10);
        _assertGrade(single, Sportsbook.Grade.Lost, 0);
        book.settle(multiple);
        book.settle(single);
        require(book.reserved() == 0);
        require(token.balanceOf(BETTOR) == 980e6 + uint256(odds) * 10);
    }

    function testMissingHalfTimeEvidenceRefundsOnlyTheAffectedTicket() public {
        uint256 full = _placeSingle(100, 2e6);
        uint256 half = _placeSingle(901, 2e6);
        _completeRegulation();
        _assertGrade(full, Sportsbook.Grade.Won, 20e6);
        _assertGrade(half, Sportsbook.Grade.Pending, 0);
        vm.warp(KICKOFF + 7 days);
        _assertGrade(half, Sportsbook.Grade.Void, 10e6);
        book.settle(half);
        require(token.balanceOf(BETTOR) == 990e6);
        require(book.reserved() == 20e6);
    }

    function testFirstHalfPricesCannotBePublishedInPlay() public {
        vm.warp(KICKOFF + 60);
        Sportsbook.Offer[] memory offers = new Sportsbook.Offer[](1);
        offers[0] = Sportsbook.Offer(800, 3e6);
        vm.expectRevert(Sportsbook.InvalidOffer.selector);
        vm.prank(PUBLISHER);
        book.publishLivePrices(fixture, KICKOFF + 60, 60, 0, 0, offers, Sportsbook.Goals(1200, 900));

        offers[0] = Sportsbook.Offer(100, 2e6);
        vm.prank(PUBLISHER);
        book.publishLivePrices(fixture, KICKOFF + 60, 60, 0, 0, offers, Sportsbook.Goals(1200, 900));
        require(book.liveOpen(fixture));
        require(book.price(fixture, 800) == 0);
        require(_placeSingle(100, 2e6) > 0);
    }

    function testMixedQuoteFitsTheReadBudget() public view {
        uint16[] memory picks = new uint16[](2);
        picks[0] = 500;
        picks[1] = 911;
        uint256 start = gasleft();
        uint32 quote = prices.quote(picks, 4000, 4000, 0, 0);
        uint256 used = start - gasleft();
        require(quote >= book.MIN_PRICE());
        require(used < 8_000_000, "quote exceeds read gas budget");
    }

    function _placeSingle(uint16 selection, uint32 odds) private returns (uint256) {
        Sportsbook.Leg[] memory legs = new Sportsbook.Leg[](1);
        legs[0] = Sportsbook.Leg(fixture, selection, odds);
        vm.prank(BETTOR);
        book.placeSingles(legs, 10e6, false);
        return book.betCount();
    }

    function _completeRegulation() private {
        vm.warp(KICKOFF + 2 hours);
        vm.prank(SIGNER);
        sports.certifyFixture(fixture, rules, SportsHub.Result.Complete, 2, 1, REGULATION_TX);
    }

    function _assertGrade(uint256 ticket, Sportsbook.Grade expected, uint256 paid) private view {
        (Sportsbook.Grade grade, uint256 payout) = book.currentGrade(ticket);
        require(grade == expected && payout == paid);
    }
}
