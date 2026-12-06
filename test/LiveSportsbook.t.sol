// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {LiveSportsbook} from "../contracts/LiveSportsbook.sol";
import {Sportsbook} from "../contracts/Sportsbook.sol";
import {SportsHub} from "../contracts/SportsHub.sol";
import {ZUSD} from "../contracts/ZUSD.sol";

interface LiveBookVm {
    function warp(uint256) external;
    function getBlockTimestamp() external view returns (uint256);
    function prank(address) external;
    function expectRevert(bytes4) external;
    function expectRevert(bytes calldata) external;
}

contract LiveSportsbookTest {
    LiveBookVm private constant vm = LiveBookVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant PUBLISHER = address(0x100);
    address private constant SIGNER = address(0x200);
    address private constant BETTOR = address(0x300);
    uint64 private constant KICKOFF = 1_800_010_800;
    ZUSD private token;
    SportsHub private registry;
    LiveSportsbook private book;

    function setUp() public {
        vm.warp(KICKOFF - 1 hours);
        token = new ZUSD();
        registry = new SportsHub(token, SIGNER, PUBLISHER);
        book = new LiveSportsbook(registry, token, PUBLISHER, address(this));
        vm.prank(PUBLISHER);
        registry.registerFixture(0, 123, KICKOFF, 42, 77, "Home", "Away");
        token.claim();
        token.approve(address(book), 1_000e6);
        book.depositReserve(1_000e6);
        vm.prank(BETTOR);
        token.claim();
        vm.prank(BETTOR);
        token.approve(address(book), 1_000e6);
    }

    function testPrematchOffersCloseAndLivePlacementRequiresFreshObservation() public {
        vm.prank(PUBLISHER);
        book.publishPrices(1, _offers(2e6));
        vm.prank(BETTOR);
        book.placeSingles(_leg(2e6), 10e6, false);

        vm.warp(KICKOFF + 30 minutes);
        _expectClosed();
        vm.expectRevert(abi.encodeWithSelector(Sportsbook.MarketClosed.selector, uint64(1)));
        vm.prank(PUBLISHER);
        book.publishPrices(1, _offers(2e6));
        _publish(30 minutes, 1, 0, 2_300_000);

        vm.expectRevert(abi.encodeWithSelector(Sportsbook.PriceChanged.selector, uint64(1), uint16(100)));
        vm.prank(BETTOR);
        book.placeSingles(_leg(2e6), 10e6, false);
        vm.prank(BETTOR);
        book.placeSingles(_leg(2_300_000), 10e6, false);
        require(book.reserved() == 43e6 && book.liveOpen(1));

        vm.warp(vm.getBlockTimestamp() + 45 seconds);
        require(!book.liveOpen(1));
        _expectClosed();
        (uint256 expired,) = book.cashoutQuote(2, 10_000);
        require(expired == 0);
        require(book.betCount() == 2 && token.balanceOf(BETTOR) == 980e6);
    }

    function testPublisherCannotBackdateOrOpenBeforeKickoff() public {
        vm.expectRevert(LiveSportsbook.InvalidLiveObservation.selector);
        _publish(0, 0, 0, 2e6);
        vm.warp(KICKOFF + 30 minutes);
        vm.expectRevert(Sportsbook.Unauthorized.selector);
        book.publishLivePrices(1, uint64(vm.getBlockTimestamp()), 30 minutes, 0, 0, _offers(2e6), Sportsbook.Goals(800, 650));
        vm.expectRevert(LiveSportsbook.InvalidLiveObservation.selector);
        vm.prank(PUBLISHER);
        book.publishLivePrices(1, uint64(vm.getBlockTimestamp() - 45), 29 minutes, 0, 0, _offers(2e6), Sportsbook.Goals(800, 650));
        _publish(30 minutes, 0, 0, 2e6);
        vm.expectRevert(LiveSportsbook.InvalidLiveObservation.selector);
        _publish(30 minutes, 1, 0, 2e6);
        vm.warp(vm.getBlockTimestamp() + 1);
        vm.expectRevert(LiveSportsbook.InvalidLiveObservation.selector);
        _publish(29 minutes, 0, 0, 2e6);
        vm.expectRevert(LiveSportsbook.InvalidLiveObservation.selector);
        _publish(30 minutes, 1, 0, 2e6);
        vm.warp(KICKOFF + 30 minutes + 45 seconds);
        vm.expectRevert(LiveSportsbook.InvalidLiveObservation.selector);
        _publish(30 minutes, 1, 0, 2e6);
        require(!book.liveOpen(1));
    }

    function testSuspensionBlocksBetsAndCashoutUntilNewQuote() public {
        vm.warp(KICKOFF + 30 minutes);
        _publish(30 minutes, 1, 0, 2e6);
        vm.prank(BETTOR);
        book.placeSingles(_leg(2e6), 10e6, false);
        (uint256 before,) = book.cashoutQuote(1, 10_000);
        require(before == 9_700_000);

        vm.prank(PUBLISHER);
        book.suspendLivePrices(1, uint64(vm.getBlockTimestamp()));
        _expectClosed();
        (uint256 suspended,) = book.cashoutQuote(1, 10_000);
        require(suspended == 0);

        vm.warp(vm.getBlockTimestamp() + 1);
        vm.expectRevert(LiveSportsbook.InvalidLiveObservation.selector);
        _publish(30 minutes, 2, 0, 1_600_000);
        _publish(30 minutes + 1, 1, 0, 1_600_000);
        (uint256 reopened, uint16 units) = book.cashoutQuote(1, 10_000);
        require(reopened == 12_125_000);
        vm.prank(BETTOR);
        book.cashout(1, 10_000, units, reopened, uint64(vm.getBlockTimestamp() + 60));
        require(book.reserved() == 0 && token.balanceOf(BETTOR) == 1_002_125_000);
    }

    function testLiveMarketsCannotQuoteAnOutcomeAlreadyDecidedByTheScore() public {
        vm.warp(KICKOFF + 50 minutes);
        Sportsbook.Offer[] memory offers = _offers(2e6);
        offers[2] = Sportsbook.Offer(203, 2e6);
        vm.expectRevert(Sportsbook.InvalidOffer.selector);
        vm.prank(PUBLISHER);
        book.publishLivePrices(1, uint64(vm.getBlockTimestamp()), 50 minutes, 3, 0, offers, Sportsbook.Goals(800, 650));
        require(!book.liveOpen(1));
    }

    function testJointLiveOddsUseCurrentScoreAndTheAcceptedPriceSettlesAgainstTheCertifiedScore() public {
        uint16[] memory picks = new uint16[](2);
        picks[0] = 100;
        picks[1] = 421;
        vm.prank(PUBLISHER);
        book.publishModeledPrices(1, _offers(2e6), Sportsbook.Goals(800, 650));
        uint32 prematch = book.matchQuote(1, picks);
        vm.warp(KICKOFF + 40 minutes);
        _publish(40 minutes, 1, 0, 2e6);
        uint32 live = book.matchQuote(1, picks);
        require(live > 1e6 && live < prematch);
        Sportsbook.MatchGroup[] memory groups = new Sportsbook.MatchGroup[](1);
        groups[0] = Sportsbook.MatchGroup(1, picks, live);
        vm.prank(BETTOR);
        book.placeGroupedMultiple(groups, 10e6);
        vm.warp(KICKOFF + 2 hours);
        require(!book.liveOpen(1) && book.matchQuote(1, picks) == 0);
        bytes32 rules = registry.fixtureHash(1);
        vm.prank(SIGNER);
        registry.certifyFixture(1, rules, SportsHub.Result.Complete, 2, 1, keccak256("Finalized GenLayer receipt"));
        book.settle(1);
        require(book.reserved() == 0 && token.balanceOf(BETTOR) == 990e6 + uint256(live) * 10);
    }

    function testClockCutoffClosesAQuoteBeforeItsNormalExpiry() public {
        vm.warp(KICKOFF + 100 minutes);
        _publish(89 minutes + 55, 1, 0, 2e6);
        require(book.liveOpen(1));
        vm.warp(vm.getBlockTimestamp() + 5);
        require(!book.liveOpen(1));
        _expectClosed();
    }

    function _publish(uint16 elapsed, uint8 home, uint8 away, uint32 odds) private {
        vm.prank(PUBLISHER);
        book.publishLivePrices(1, uint64(vm.getBlockTimestamp()), elapsed, home, away, _offers(odds), Sportsbook.Goals(800, 650));
    }

    function _expectClosed() private {
        vm.expectRevert(abi.encodeWithSelector(Sportsbook.MarketClosed.selector, uint64(1)));
        vm.prank(BETTOR);
        book.placeSingles(_leg(2e6), 10e6, false);
    }

    function _offers(uint32 home) private pure returns (Sportsbook.Offer[] memory offers) {
        offers = new Sportsbook.Offer[](3);
        offers[0] = Sportsbook.Offer(100, home);
        offers[1] = Sportsbook.Offer(102, 4e6);
        offers[2] = Sportsbook.Offer(421, 10e6);
    }

    function _leg(uint32 odds) private pure returns (Sportsbook.Leg[] memory legs) {
        legs = new Sportsbook.Leg[](1);
        legs[0] = Sportsbook.Leg(1, 100, odds);
    }
}
