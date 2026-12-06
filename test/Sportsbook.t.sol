// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SportsHub} from "../contracts/SportsHub.sol";
import {Sportsbook} from "../contracts/Sportsbook.sol";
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
        (, uint8 size,) = book.ticketDetails(id);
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
        (, , uint16[][] memory saved) = book.ticketDetails(id);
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
        vm.expectRevert(abi.encodeWithSelector(Sportsbook.InsufficientReserve.selector, 80e6, 10e6));
        Sportsbook.Leg[] memory selected = _multiple();
        vm.prank(PLAYER);
        book.placeMultiple(selected, 10e6);
        vm.expectRevert(Sportsbook.StakeOutOfRange.selector);
        vm.prank(PLAYER);
        book.placeSingles(selected, 2_999_999, true);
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
