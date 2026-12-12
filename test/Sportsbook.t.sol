// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SportsHub} from "../contracts/SportsHub.sol";
import {Sportsbook} from "../contracts/Sportsbook.sol";
import {LossSettlement} from "../contracts/LossSettlement.sol";
import {WinClaims} from "../contracts/WinClaims.sol";
import {ZUSD} from "../contracts/ZUSD.sol";

interface BookVm {
    function warp(uint256) external;
    function prank(address) external;
    function expectRevert(bytes4) external;
    function expectRevert(bytes calldata) external;
}

contract SportsbookTest {
    BookVm private constant vm = BookVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant REGISTRAR = address(0x100);
    address private constant SIGNER = address(0x200);
    address private constant PLAYER = address(0x300);
    uint64 private constant KICKOFF = 1_800_010_800;
    bytes32 private constant VERIFIED = keccak256("finalized Studio receipt");
    ZUSD private token;
    SportsHub private registry;
    Sportsbook private book;

    function setUp() public {
        vm.warp(KICKOFF - 1 hours);
        token = new ZUSD();
        registry = new SportsHub(IERC20(address(token)), SIGNER, REGISTRAR);
        book = new Sportsbook(registry, token, REGISTRAR, address(this));
        for (uint64 id = 1; id <= 3; ++id) {
            vm.prank(REGISTRAR);
            registry.registerFixture(0, id, KICKOFF, 42, 77, "Home", "Away");
            _prices(id, 2e6);
        }
        token.claim();
        token.approve(address(book), 1_000e6);
        book.depositReserve(1_000e6);
        vm.prank(PLAYER);
        token.claim();
        vm.prank(PLAYER);
        token.approve(address(book), 1_000e6);
    }

    function testSingleTotalIsSplitOnChainWithoutChargingExtra() public {
        Sportsbook.Leg[] memory selected = new Sportsbook.Leg[](3);
        selected[0] = Sportsbook.Leg(1, 215, 1_230_000);
        selected[1] = Sportsbook.Leg(1, 204, 2_150_000);
        selected[2] = Sportsbook.Leg(1, 213, 2_440_000);
        vm.prank(PLAYER);
        book.placeSingles(selected, 100e6, true);
        require(token.balanceOf(PLAYER) == 900e6);
        (uint256 count,, Sportsbook.Bet[] memory entries) = book.myBets(PLAYER, 0, 8);
        require(count == 3 && entries[0].stake == 33_333_333 && entries[1].stake == 33_333_333 && entries[2].stake == 33_333_334);

        vm.warp(KICKOFF + 2 hours);
        _score(1, SportsHub.Result.Complete, 3, 1);
        book.settle(1);
        book.settle(2);
        book.settle(3);
        require(book.reserved() == 0);
        require(token.balanceOf(PLAYER) == 1_012_666_665);
    }

    function testMultipleLocksOldPricesAndDropsVoidLeg() public {
        Sportsbook.Leg[] memory selected = _multiple();
        vm.prank(PLAYER);
        book.placeMultiple(selected, 10e6);
        require(book.reserved() == 80e6);
        _prices(1, 3e6); // The accepted price remains 2.00.
        vm.warp(KICKOFF + 2 hours);
        _score(1, SportsHub.Result.Complete, 2, 0);
        _score(2, SportsHub.Result.Void, 0, 0);
        _score(3, SportsHub.Result.Complete, 1, 0);
        (Sportsbook.Grade result, uint256 amount) = book.currentGrade(1);
        require(result == Sportsbook.Grade.Won && amount == 40e6);
        book.settle(1);
        require(book.reserved() == 0 && token.balanceOf(PLAYER) == 1030e6);
        vm.expectRevert(Sportsbook.AlreadySettled.selector);
        book.settle(1);
    }

    function testContractRejectsOddsChangeAndDuplicateFixtures() public {
        Sportsbook.Leg[] memory selected = _multiple();
        _prices(2, 3e6);
        vm.expectRevert(abi.encodeWithSelector(Sportsbook.PriceChanged.selector, uint64(2), uint16(100)));
        vm.prank(PLAYER);
        book.placeMultiple(selected, 10e6);
        selected[1].fixtureId = 1;
        vm.expectRevert(Sportsbook.InvalidSlip.selector);
        vm.prank(PLAYER);
        book.placeMultiple(selected, 10e6);
        require(book.betCount() == 0);
    }

    function testPerSingleAmountRepeatAndReserveCannotBeWithdrawn() public {
        Sportsbook.Leg[] memory selected = _multiple();
        vm.prank(PLAYER);
        book.placeSingles(selected, 100e6, false);
        require(token.balanceOf(PLAYER) == 700e6 && book.reserved() == 600e6);
        require(book.freeReserve() == 700e6);
        vm.expectRevert(abi.encodeWithSelector(Sportsbook.InsufficientReserve.selector, 701e6, 700e6));
        book.withdrawReserve(701e6);
    }

    function testLosingHundredZUSDCStakeHasZeroPayoutAndIncreasesFreeReserve() public {
        LossSettlement keeper = new LossSettlement();
        uint256 initialReserve = book.freeReserve();
        uint256 initialPlayerBalance = token.balanceOf(PLAYER);
        Sportsbook.Leg[] memory selection = new Sportsbook.Leg[](1);
        selection[0] = Sportsbook.Leg(1, 100, 2e6);
        vm.prank(PLAYER);
        book.placeSingles(selection, 100e6, false);
        require(book.freeReserve() == initialReserve - 100e6 && book.reserved() == 200e6);

        vm.warp(KICKOFF + 2 hours);
        _score(1, SportsHub.Result.Complete, 0, 1);
        (Sportsbook.Grade grade, uint256 payout) = book.currentGrade(1);
        require(grade == Sportsbook.Grade.Lost && payout == 0);
        uint256[] memory ids = new uint256[](1);
        ids[0] = 1;
        keeper.release(book, ids);
        (, grade,,, payout) = book.bets(1);
        require(grade == Sportsbook.Grade.Lost && payout == 0);
        require(token.balanceOf(PLAYER) == initialPlayerBalance - 100e6);
        require(book.freeReserve() == initialReserve + 100e6 && book.reserved() == 0);
        keeper.release(book, ids);
        require(book.freeReserve() == initialReserve + 100e6);
    }

    function testBatchClaimPaysOwnWinsOnlyAndSkipsRepeatedTickets() public {
        WinClaims claims = new WinClaims();
        Sportsbook.Leg[] memory picks = _multiple();
        vm.prank(PLAYER);
        book.placeSingles(picks, 10e6, false);
        picks = new Sportsbook.Leg[](1);
        picks[0] = Sportsbook.Leg(1, 100, 2e6);
        address other = address(0x400);
        vm.prank(other);
        token.claim();
        vm.prank(other);
        token.approve(address(book), 10e6);
        vm.prank(other);
        book.placeSingles(picks, 10e6, false);
        uint256 otherBalance = token.balanceOf(other);

        vm.warp(KICKOFF + 2 hours);
        _score(1, SportsHub.Result.Complete, 2, 1);
        _score(2, SportsHub.Result.Complete, 1, 0);
        _score(3, SportsHub.Result.Void, 0, 0);
        (uint256 total, uint256[] memory wins, uint256 count) = claims.winningTickets(book, PLAYER, 0, 3);
        require(total == 3 && count == 2 && wins[0] == 2 && wins[1] == 1);

        uint256[] memory batch = new uint256[](5);
        batch[0] = 1;
        batch[1] = 1;
        batch[2] = 2;
        batch[3] = 3;
        batch[4] = 4;
        vm.prank(PLAYER);
        require(claims.claimWins(book, batch) == 2);
        require(token.balanceOf(PLAYER) == 1010e6 && token.balanceOf(other) == otherBalance);
        (,, count) = claims.winningTickets(book, PLAYER, 0, 3);
        require(count == 0 && book.reserved() == 40e6);
        vm.expectRevert(WinClaims.NoClaimableWins.selector);
        vm.prank(PLAYER);
        claims.claimWins(book, batch);
    }

    function testBatchReleasesLossesAcrossWalletsAndLeavesOtherTicketsClaimable() public {
        LossSettlement keeper = new LossSettlement();
        Sportsbook.Leg[] memory selection = new Sportsbook.Leg[](1);
        for (uint160 i; i < 256; ++i) {
            address bettor = address(uint160(0x1000) + i);
            vm.prank(bettor);
            token.claim();
            vm.prank(bettor);
            token.approve(address(book), 1e6);
            // Four groups contain losses, wins, refunds and unresolved tickets.
            uint16 pick = i % 4 == 0 ? 101 : 100;
            uint64 fixture = i % 4 < 2 ? 1 : i % 4 == 2 ? 2 : 3;
            selection[0] = Sportsbook.Leg(fixture, pick, book.price(fixture, pick));
            vm.prank(bettor);
            book.placeSingles(selection, 1e6, false);
        }

        vm.warp(KICKOFF + 2 hours);
        _score(1, SportsHub.Result.Complete, 2, 1);
        _score(2, SportsHub.Result.Void, 0, 0);
        uint256 balance = token.balanceOf(address(book));
        uint256 reserved = book.reserved();
        uint256 available = book.freeReserve();
        uint256[] memory page = new uint256[](16);
        require(keeper.findLosses(book, 1, page.length) == 0x1111);
        for (uint256 offset; offset < 256; offset += page.length) {
            for (uint256 i; i < page.length; ++i) page[i] = offset + i + 1;
            keeper.release(book, page);
        }

        uint256 released = 64 * uint256(book.price(1, 101));
        for (uint160 i; i < 256; ++i) {
            (, Sportsbook.Grade grade,,, uint256 payout) = book.bets(i + 1);
            require(grade == (i % 4 == 0 ? Sportsbook.Grade.Lost : Sportsbook.Grade.Pending) && payout == 0);
            require(token.balanceOf(address(uint160(0x1000) + i)) == 999e6);
        }
        require(token.balanceOf(address(book)) == balance && book.reserved() == reserved - released);
        require(book.freeReserve() == available + released);
        require(keeper.findLosses(book, 1, page.length) == 0);

        page[0] = 1;
        page[1] = 1280;
        keeper.release(book, page);
        require(book.freeReserve() == available + released);
        book.settle(2);
        book.settle(3);
        require(token.balanceOf(address(0x1001)) == 1001e6 && token.balanceOf(address(0x1002)) == 1000e6);
    }

    function testBatchFindsTheLastLosingLegInTheLargestMultiple() public {
        LossSettlement keeper = new LossSettlement();
        Sportsbook.Leg[] memory legs = new Sportsbook.Leg[](50);
        for (uint64 id = 1; id <= 50; ++id) {
            if (id > 3) {
                vm.prank(REGISTRAR);
                registry.registerFixture(0, id, KICKOFF, 42, 77,
                    "ABCDEFGHIJKLMNOPQRSTUVWXYZABCDEFGHIJKLMNOPQRSTUVWXYZABCDEFGHIJKL",
                    "abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcdefghijkl");
            }
            _prices(id, 1_010_000);
            legs[id - 1] = Sportsbook.Leg(id, 100, 1_010_000);
        }
        vm.prank(PLAYER);
        book.placeMultiple(legs, 1e6);
        vm.warp(KICKOFF + 2 hours);
        _score(50, SportsHub.Result.Complete, 0, 1);
        require(keeper.findLosses(book, 1, 1) == 1);
        uint256[] memory ids = new uint256[](1);
        ids[0] = 1;
        keeper.release(book, ids);
        require(book.reserved() == 0 && book.freeReserve() == 1001e6 && token.balanceOf(PLAYER) == 999e6);
    }

    function testSinglesRejectOpposingOutcomesInTheSameMarket() public {
        Sportsbook.Leg[] memory selected = new Sportsbook.Leg[](2);
        selected[0] = Sportsbook.Leg(1, 100, 2e6);
        selected[1] = Sportsbook.Leg(1, 101, 3_200_000);
        vm.expectRevert(abi.encodeWithSelector(Sportsbook.DuplicateMarket.selector, uint64(1), uint16(100)));
        vm.prank(PLAYER);
        book.placeSingles(selected, 10e6, true);

        selected[0] = Sportsbook.Leg(1, 203, 1_900_000);
        selected[1] = Sportsbook.Leg(1, 213, 2_440_000);
        vm.expectRevert(abi.encodeWithSelector(Sportsbook.DuplicateMarket.selector, uint64(1), uint16(203)));
        vm.prank(PLAYER);
        book.placeSingles(selected, 10e6, true);
        require(book.betCount() == 0 && token.balanceOf(PLAYER) == 1000e6);
    }

    function testSystemSplitsStakeReservesReturnAndPaysOnlySuccessfulCombinations() public {
        vm.prank(PLAYER);
        uint256 id = book.placeSystem(_multiple(), 2, 10e6);
        (, uint8 size,,) = book.ticketDetails(id);
        require(size == 2 && book.reserved() == 40e6 && token.balanceOf(PLAYER) == 990e6);
        vm.warp(KICKOFF + 2 hours);
        _score(1, SportsHub.Result.Complete, 2, 0);
        _score(2, SportsHub.Result.Void, 0, 0);
        _score(3, SportsHub.Result.Complete, 0, 2);
        (Sportsbook.Grade grade, uint256 amount) = book.currentGrade(id);
        require(grade == Sportsbook.Grade.Won && amount == 6_666_668);
        book.settle(id);
        require(book.reserved() == 0 && token.balanceOf(PLAYER) == 996_666_668);
    }

    function testSystemRejectsRepeatedFixtureAndInvalidSize() public {
        Sportsbook.Leg[] memory legs = _multiple();
        vm.expectRevert(Sportsbook.InvalidSlip.selector);
        vm.prank(PLAYER);
        book.placeSystem(legs, 3, 10e6);
        legs[1].fixtureId = 1;
        vm.expectRevert(Sportsbook.InvalidSlip.selector);
        vm.prank(PLAYER);
        book.placeSystem(legs, 2, 10e6);
    }

    function testBankerSystemSplitsOneStakeAndEnforcesTheBankerInEveryCombo() public {
        vm.prank(PLAYER);
        uint256 id = book.placeSystemWithBankers(_multiple(), 2, 2, 10_000_001);
        (,,, uint16 bankers) = book.ticketDetails(id);
        require(bankers == 2 && book.reserved() == 40_000_004);
        require(token.balanceOf(PLAYER) == 989_999_999);
        vm.warp(KICKOFF + 2 hours);
        _score(1, SportsHub.Result.Complete, 2, 0);
        _score(2, SportsHub.Result.Complete, 2, 0);
        _score(3, SportsHub.Result.Complete, 0, 2);
        (Sportsbook.Grade grade, uint256 amount) = book.currentGrade(id);
        require(grade == Sportsbook.Grade.Won && amount == 20_000_004);
        book.settle(id);
        require(book.reserved() == 0 && token.balanceOf(PLAYER) == 1_010_000_003);
    }

    function testBankerLossSettlesImmediatelyAndRetainsTheStake() public {
        vm.prank(PLAYER);
        uint256 id = book.placeSystemWithBankers(_multiple(), 2, 2, 10e6);
        vm.warp(KICKOFF + 2 hours);
        _score(2, SportsHub.Result.Complete, 0, 2);
        (Sportsbook.Grade grade, uint256 amount) = book.currentGrade(id);
        require(grade == Sportsbook.Grade.Lost && amount == 0);
        LossSettlement helper = new LossSettlement();
        require(helper.findLosses(book, id, 1) == 1);
        uint256[] memory ids = new uint256[](1);
        ids[0] = id;
        helper.release(book, ids);
        require(book.freeReserve() == 1_010e6 && book.reserved() == 0 && token.balanceOf(PLAYER) == 990e6);
    }

    function testVoidedBankerSettlesAtOne() public {
        vm.prank(PLAYER);
        uint256 winning = book.placeSystemWithBankers(_multiple(), 2, 2, 10e6);
        vm.warp(KICKOFF + 2 hours);
        _score(2, SportsHub.Result.Void, 0, 0);
        _score(1, SportsHub.Result.Void, 0, 0);
        _score(3, SportsHub.Result.Complete, 2, 0);
        (Sportsbook.Grade grade, uint256 amount) = book.currentGrade(winning);
        require(grade == Sportsbook.Grade.Won && amount == 15e6);
        book.settle(winning);
        require(book.reserved() == 0 && token.balanceOf(PLAYER) == 1_005e6);
    }

    function testBankerSystemRejectsAnOutOfRangeMaskOrTooManyBankers() public {
        Sportsbook.Leg[] memory legs = _multiple();
        vm.expectRevert(Sportsbook.InvalidSlip.selector);
        vm.prank(PLAYER);
        book.placeSystemWithBankers(legs, 2, 8, 10e6);
        vm.expectRevert(Sportsbook.InvalidSlip.selector);
        vm.prank(PLAYER);
        book.placeSystemWithBankers(legs, 2, 3, 10e6);
        require(book.betCount() == 0 && book.reserved() == 0 && token.balanceOf(PLAYER) == 1_000e6);
    }

    function testSameMatchQuoteRejectsContradictionsAndEnforcesTheAcceptedPrice() public {
        Sportsbook.Offer[] memory offers = _offers(2e6);
        vm.prank(REGISTRAR);
        book.publishModeledPrices(1, offers, Sportsbook.Goals(1400, 1100));
        uint16[] memory picks = new uint16[](2);
        picks[0] = 204;
        picks[1] = 213;
        require(book.matchQuote(1, picks) == 0);
        picks[0] = 100;
        uint32 quote = book.matchQuote(1, picks);
        require(quote > 2e6 && quote != uint256(2e6) * 2_440_000 / 1e6);
        Sportsbook.MatchGroup[] memory groups = new Sportsbook.MatchGroup[](1);
        groups[0] = Sportsbook.MatchGroup(1, picks, quote + 1);
        vm.expectRevert(abi.encodeWithSelector(Sportsbook.PriceChanged.selector, uint64(1), uint16(100)));
        vm.prank(PLAYER);
        book.placeGroupedMultiple(groups, 10e6);
        groups[0].price = quote;
        vm.prank(PLAYER);
        uint256 id = book.placeGroupedMultiple(groups, 10e6);
        require(token.balanceOf(PLAYER) == 990e6 && book.reserved() == uint256(quote) * 10);
        (, , uint16[][] memory saved,) = book.ticketDetails(id);
        require(saved.length == 1 && saved[0].length == 2 && saved[0][1] == 213);
        _prices(1, 3e6);
        vm.warp(KICKOFF + 2 hours);
        _score(1, SportsHub.Result.Complete, 2, 0);
        book.settle(id);
        require(book.reserved() == 0 && token.balanceOf(PLAYER) == 990e6 + uint256(quote) * 10);
    }

    function testLargestSystemFitsTheTransactionGasBudget() public {
        Sportsbook.Leg[] memory legs = new Sportsbook.Leg[](15);
        for (uint64 id = 1; id <= 15; ++id) {
            if (id > 3) {
                vm.prank(REGISTRAR);
                registry.registerFixture(0, id, KICKOFF, 42, 77, "Home", "Away");
            }
            _prices(id, 1_010_000);
            legs[id - 1] = Sportsbook.Leg(id, 100, 1_010_000);
        }
        uint256 beforeGas = gasleft();
        vm.prank(PLAYER);
        uint256 ticketId = book.placeSystem(legs, 7, 100e6);
        require(beforeGas - gasleft() < 15_000_000);
        uint256 potential = book.reserved();
        vm.warp(KICKOFF + 2 hours);
        for (uint64 fixtureId = 1; fixtureId <= 15; ++fixtureId) _score(fixtureId, SportsHub.Result.Complete, 1, 0);
        beforeGas = gasleft();
        book.settle(ticketId);
        require(beforeGas - gasleft() < 15_000_000);
        require(book.reserved() == 0 && token.balanceOf(PLAYER) == 900e6 + potential);
    }

    function testNoPublishOrStakeAfterMarketCloseAndTimeoutVoids() public {
        Sportsbook.Leg[] memory selected = _multiple();
        vm.prank(PLAYER);
        book.placeMultiple(selected, 10e6);
        vm.warp(KICKOFF - 5 minutes);
        vm.expectRevert(abi.encodeWithSelector(Sportsbook.MarketClosed.selector, uint64(1)));
        vm.prank(PLAYER);
        book.placeMultiple(selected, 10e6);
        vm.expectRevert(Sportsbook.AwaitingResults.selector);
        book.settle(1);
        vm.warp(KICKOFF + 7 days);
        book.settle(1);
        require(token.balanceOf(PLAYER) == 1000e6 && book.reserved() == 0);
    }

    function testReserveRequiredAndSplitMinimumEnforced() public {
        book.withdrawReserve(1000e6);
        vm.expectRevert(abi.encodeWithSelector(Sportsbook.InsufficientReserve.selector, 20e6, 10e6));
        Sportsbook.Leg[] memory selected = _multiple();
        vm.prank(PLAYER);
        book.placeMultiple(selected, 10e6);
        vm.expectRevert(Sportsbook.StakeOutOfRange.selector);
        vm.prank(PLAYER);
        book.placeSingles(selected, 2_999_999, true);
    }

    function testSinglePaysItsFullLockedReturnAboveFiveHundred() public {
        _prices(1, 7e6);
        Sportsbook.Leg[] memory legs = new Sportsbook.Leg[](1);
        legs[0] = Sportsbook.Leg(1, 100, 7e6);
        vm.prank(PLAYER);
        book.placeSingles(legs, 100e6, true);
        require(book.reserved() == 700e6);
        vm.warp(KICKOFF + 2 hours);
        _score(1, SportsHub.Result.Complete, 2, 0);
        book.settle(1);
        require(token.balanceOf(PLAYER) == 1600e6 && book.reserved() == 0);
    }

    function testUnbackedMultipleRevertsBeforeTakingStake() public {
        Sportsbook.Leg[] memory legs = _multiple();
        for (uint64 id = 1; id <= 3; ++id) {
            _prices(id, 100e6);
            legs[id - 1].price = 100e6;
        }
        vm.expectRevert(abi.encodeWithSelector(Sportsbook.InsufficientReserve.selector, 100_000e6, 1010e6));
        vm.prank(PLAYER);
        book.placeMultiple(legs, 10e6);
        require(token.balanceOf(PLAYER) == 1000e6 && book.betCount() == 0 && book.reserved() == 0);
    }

    function testSystemPaysAllWinningCombinationsAboveFiveHundred() public {
        Sportsbook.Leg[] memory legs = _multiple();
        for (uint64 id = 1; id <= 3; ++id) {
            _prices(id, 5e6);
            legs[id - 1].price = 5e6;
        }
        vm.prank(PLAYER);
        uint256 ticket = book.placeSystem(legs, 2, 30e6);
        require(book.reserved() == 750e6);
        vm.warp(KICKOFF + 2 hours);
        for (uint64 id = 1; id <= 3; ++id) _score(id, SportsHub.Result.Complete, 2, 0);
        book.settle(ticket);
        require(token.balanceOf(PLAYER) == 1720e6 && book.reserved() == 0);
    }

    function testFullCashoutUsesCurrentPriceAndReleasesReserveOnce() public {
        _single(10e6);
        (uint256 quote, uint16 units) = book.cashoutQuote(1, 10_000);
        require(quote == 9_700_000 && units == 10_000);
        uint64 deadline = uint64(block.timestamp + 120);
        vm.expectRevert(Sportsbook.Unauthorized.selector);
        book.cashout(1, 10_000, units, quote, deadline);
        _prices(1, 4e6);
        vm.expectRevert(Sportsbook.CashoutQuoteChanged.selector);
        vm.prank(PLAYER);
        book.cashout(1, 10_000, units, quote, deadline);
        (quote, units) = book.cashoutQuote(1, 10_000);
        require(quote == 4_850_000);
        vm.prank(PLAYER);
        book.cashout(1, 10_000, units, quote, deadline);
        (Sportsbook.Grade grade, uint256 payout, Sportsbook.CashoutState memory state) = book.ticketOutcome(1);
        require(grade == Sportsbook.Grade.CashedOut && payout == quote && state.retired == 10_000);
        require(token.balanceOf(PLAYER) == 994_850_000 && book.reserved() == 0);
        vm.expectRevert(Sportsbook.AlreadySettled.selector);
        book.settle(1);
    }

    function testPartialCashoutLeavesOnlyTheRemainingWinningShare() public {
        _single(10e6);
        (uint256 quote, uint16 units) = book.cashoutQuote(1, 2500);
        require(quote == 2_425_000 && units == 2500);
        uint64 deadline = uint64(block.timestamp + 120);
        vm.prank(PLAYER);
        book.cashout(1, 2500, units, quote, deadline);
        require(book.reserved() == 15e6);
        (quote, units) = book.cashoutQuote(1, 5000);
        require(quote == 3_637_500 && units == 3750);
        vm.prank(PLAYER);
        book.cashout(1, 5000, units, quote, deadline);
        require(book.reserved() == 7_500_000);
        vm.warp(KICKOFF + 2 hours);
        _score(1, SportsHub.Result.Complete, 1, 0);
        book.settle(1);
        require(token.balanceOf(PLAYER) == 1_003_562_500 && book.reserved() == 0);
    }

    function testCashoutStopsAtMarketCutoffAndExpires() public {
        _single(10e6);
        (uint256 quote, uint16 units) = book.cashoutQuote(1, 10_000);
        vm.expectRevert(Sportsbook.CashoutExpired.selector);
        vm.prank(PLAYER);
        book.cashout(1, 10_000, units, quote, uint64(block.timestamp - 1));
        vm.warp(KICKOFF - 5 minutes);
        (quote, units) = book.cashoutQuote(1, 10_000);
        require(quote == 0 && units == 0);
        vm.expectRevert(Sportsbook.CashoutUnavailable.selector);
        vm.prank(PLAYER);
        book.cashout(1, 10_000, 10_000, 1, uint64(block.timestamp + 120));
        require(book.reserved() == 20e6 && token.balanceOf(PLAYER) == 990e6);
    }

    function testEditBetAtomicallyAppliesCreditAndLocksReplacementAtCurrentOdds() public {
        _single(10e6);
        (uint256 credit, uint16 units) = book.cashoutQuote(1, 10_000);
        Sportsbook.Leg[] memory selection = new Sportsbook.Leg[](1);
        selection[0] = Sportsbook.Leg(2, 100, 2e6);
        _prices(2, 3e6);
        uint64 deadline = uint64(block.timestamp + 120);
        vm.expectRevert(abi.encodeWithSelector(Sportsbook.PriceChanged.selector, uint64(2), uint16(100)));
        vm.prank(PLAYER);
        book.editBet(1, selection, 20e6, units, credit, deadline);
        require(book.reserved() == 20e6 && token.balanceOf(PLAYER) == 990e6 && book.betCount() == 1);
        selection[0].price = 3e6;
        vm.prank(PLAYER);
        uint256 newId = book.editBet(1, selection, 20e6, units, credit, deadline);
        (Sportsbook.Grade grade, uint256 payout) = book.currentGrade(1);
        require(newId == 2 && grade == Sportsbook.Grade.CashedOut && payout == credit);
        require(book.reserved() == 60e6 && token.balanceOf(PLAYER) == 979_700_000);
        require(book.ticketLegs(newId)[0].price == 3e6);
    }

    function _single(uint128 stake) private {
        Sportsbook.Leg[] memory selection = new Sportsbook.Leg[](1);
        selection[0] = Sportsbook.Leg(1, 100, 2e6);
        vm.prank(PLAYER);
        book.placeSingles(selection, stake, true);
    }

    function _prices(uint64 id, uint32 home) private {
        vm.prank(REGISTRAR);
        book.publishPrices(id, _offers(home));
    }

    function _offers(uint32 home) private pure returns (Sportsbook.Offer[] memory) {
        Sportsbook.Offer[] memory offers = new Sportsbook.Offer[](6);
        offers[0] = Sportsbook.Offer(100, home);
        offers[1] = Sportsbook.Offer(101, 3_200_000);
        offers[2] = Sportsbook.Offer(203, 1_900_000);
        offers[3] = Sportsbook.Offer(204, 2_150_000);
        offers[4] = Sportsbook.Offer(213, 2_440_000);
        offers[5] = Sportsbook.Offer(215, 1_230_000);
        return offers;
    }

    function _multiple() private pure returns (Sportsbook.Leg[] memory selected) {
        selected = new Sportsbook.Leg[](3);
        for (uint64 id = 1; id <= 3; ++id) selected[id - 1] = Sportsbook.Leg(id, 100, 2e6);
    }

    function _score(uint256 id, SportsHub.Result grade, uint8 home, uint8 away) private {
        bytes32 rules = registry.fixtureHash(id);
        vm.prank(SIGNER);
        registry.certifyFixture(id, rules, grade, home, away, keccak256(abi.encode(VERIFIED, id)));
    }
}
