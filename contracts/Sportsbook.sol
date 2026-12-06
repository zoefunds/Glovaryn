// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SportsHub} from "./SportsHub.sol";
import {FootballRules} from "./FootballRules.sol";

contract Sportsbook is ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Grade { Pending, Won, Lost, Void }

    struct Offer {
        uint16 selection;
        uint32 price;
    }

    struct Leg {
        uint64 fixtureId;
        uint16 selection;
        uint32 price;
    }

    struct Bet {
        address bettor;
        Grade grade;
        uint128 stake;
        uint128 potentialReturn;
        uint128 payout;
    }

    uint32 public constant ONE = 1e6;
    uint32 public constant MIN_PRICE = 1_010_000;
    uint32 public constant MAX_PRICE = 100e6;
    uint256 public constant MIN_STAKE = 1e6;
    uint256 public constant MAX_STAKE = 100e6;
    uint256 public constant MAX_PAYOUT = 500e6;
    uint256 public constant MAX_LEGS = 50;
    uint256 public constant MAX_SINGLES = 50;

    IERC20 public immutable token;
    SportsHub public immutable sports;
    address public immutable publisher;
    address public immutable treasury;
    uint256 public reserved;
    uint256 public betCount;

    mapping(uint64 => mapping(uint16 => uint32)) public price;
    mapping(uint64 => Offer[]) private fixtureOffers;
    mapping(uint256 => Bet) public bets;
    mapping(uint256 => Leg[]) private placedLegs;
    mapping(address => uint256[]) private walletBets;

    error Unauthorized();
    error InvalidFixture();
    error InvalidOffer();
    error InvalidSlip();
    error DuplicateMarket(uint64 fixtureId, uint16 marketGroup);
    error StakeOutOfRange();
    error PriceChanged(uint64 fixtureId, uint16 selection);
    error MarketClosed(uint64 fixtureId);
    error InsufficientReserve(uint256 required, uint256 available);
    error UnknownBet();
    error AlreadySettled();
    error AwaitingResults();

    event PricesPublished(uint64 indexed fixtureId, uint256 count);
    event BetPlaced(uint256 indexed betId, address indexed bettor, uint256 stake, uint256 potentialReturn, uint256 legs);
    event BetSettled(uint256 indexed betId, Grade grade, uint256 payout);
    event ReserveDeposited(address indexed account, uint256 value);
    event ReserveWithdrawn(address indexed account, uint256 value);

    constructor(SportsHub registry, address pricePublisher, address reserveTreasury) {
        if (address(registry).code.length == 0 || pricePublisher == address(0) || reserveTreasury == address(0)
            || pricePublisher == reserveTreasury || registry.settlementSigner() == pricePublisher) revert Unauthorized();
        token = registry.token();
        sports = registry;
        publisher = pricePublisher;
        treasury = reserveTreasury;
    }

    function publishPrices(uint64 fixtureId, Offer[] calldata offers) external {
        if (msg.sender != publisher) revert Unauthorized();
        _openFixture(fixtureId);
        if (offers.length > 24) revert InvalidOffer();
        Offer[] storage previous = fixtureOffers[fixtureId];
        for (uint256 i; i < previous.length; ++i) delete price[fixtureId][previous[i].selection];
        delete fixtureOffers[fixtureId];

        uint16 last;
        for (uint256 i; i < offers.length; ++i) {
            Offer calldata offer = offers[i];
            if (offer.selection <= last || offer.price < MIN_PRICE || offer.price > MAX_PRICE
                || !FootballRules.validSingle(offer.selection)) revert InvalidOffer();
            fixtureOffers[fixtureId].push(offer);
            price[fixtureId][offer.selection] = offer.price;
            last = offer.selection;
        }
        emit PricesPublished(fixtureId, offers.length);
    }

    function offersFor(uint64 fixtureId) external view returns (Offer[] memory) {
        return fixtureOffers[fixtureId];
    }

    function matchPrices(uint64[] calldata fixtureIds) external view returns (uint32[3][] memory odds) {
        if (fixtureIds.length > 64) revert InvalidSlip();
        odds = new uint32[3][](fixtureIds.length);
        for (uint256 i; i < fixtureIds.length; ++i) {
            for (uint16 j; j < 3; ++j) odds[i][j] = price[fixtureIds[i]][100 + j];
        }
    }

    function depositReserve(uint256 amount) external nonReentrant {
        if (amount == 0) revert StakeOutOfRange();
        token.safeTransferFrom(msg.sender, address(this), amount);
        emit ReserveDeposited(msg.sender, amount);
    }

    function withdrawReserve(uint256 amount) external nonReentrant {
        if (msg.sender != treasury) revert Unauthorized();
        uint256 available = freeReserve();
        if (amount > available) revert InsufficientReserve(amount, available);
        token.safeTransfer(treasury, amount);
        emit ReserveWithdrawn(treasury, amount);
    }

    function freeReserve() public view returns (uint256) {
        return token.balanceOf(address(this)) - reserved;
    }

    function placeMultiple(Leg[] calldata legs, uint128 stake) external nonReentrant returns (uint256 id) {
        if (legs.length < 2 || legs.length > MAX_LEGS) revert InvalidSlip();
        _validateStake(stake);
        uint256 payout = stake;
        uint64 previous;
        for (uint256 i; i < legs.length; ++i) {
            Leg calldata leg = legs[i];
            // Order by fixture ID and accept one independent price per fixture.
            if (leg.fixtureId <= previous) revert InvalidSlip();
            previous = leg.fixtureId;
            _verifyLeg(leg);
            payout = _multiply(payout, leg.price);
        }
        _reserve(stake, payout);
        id = _record(stake, uint128(payout), legs.length);
        for (uint256 i; i < legs.length; ++i) placedLegs[id].push(legs[i]);
    }

    function placeSingles(Leg[] calldata legs, uint128 amount, bool splitTotal) external nonReentrant {
        uint256 count = legs.length;
        if (count == 0 || count > MAX_SINGLES) revert InvalidSlip();
        uint128 share = splitTotal ? uint128(uint256(amount) / count) : amount;
        uint256 remainder = splitTotal ? uint256(amount) % count : 0;
        _validateStake(share);
        if (remainder != 0) _validateStake(share + 1);

        _checkDistinctMarkets(legs);
        uint256 totalPayout;
        for (uint256 i; i < count; ++i) {
            uint128 stake = share + (i < remainder ? 1 : 0);
            _verifyLeg(legs[i]);
            uint256 payout = _multiply(stake, legs[i].price);
            totalPayout += payout;
            uint256 id = _record(stake, uint128(payout), 1);
            placedLegs[id].push(legs[i]);
        }
        _reserve(splitTotal ? amount : uint256(amount) * count, totalPayout);
    }

    function ticketLegs(uint256 id) external view returns (Leg[] memory) {
        return placedLegs[id];
    }

    function myBets(address wallet, uint256 offset, uint256 limit) external view returns (uint256 total, uint256[] memory ids, Bet[] memory entries) {
        if (limit > 32) revert InvalidSlip();
        total = walletBets[wallet].length;
        uint256 available = offset < total ? total - offset : 0;
        uint256 count = Math.min(available, limit);
        ids = new uint256[](count);
        entries = new Bet[](count);
        for (uint256 i; i < count; ++i) {
            uint256 id = walletBets[wallet][available - i - 1];
            ids[i] = id;
            entries[i] = bets[id];
        }
    }

    function gradeLeg(Leg memory leg) public view returns (Grade) {
        SportsHub.Fixture memory fixture = sports.fixture(leg.fixtureId);
        if (fixture.result == SportsHub.Result.Void) return Grade.Void;
        if (fixture.result == SportsHub.Result.Pending) {
            return block.timestamp >= uint256(fixture.kickoff) + 7 days ? Grade.Void : Grade.Pending;
        }
        return FootballRules.winsSingle(leg.selection, fixture.homeGoals, fixture.awayGoals) ? Grade.Won : Grade.Lost;
    }

    function currentGrade(uint256 id) public view returns (Grade grade, uint256 payout) {
        Bet storage ticket = bets[id];
        if (ticket.bettor == address(0)) revert UnknownBet();
        if (ticket.grade != Grade.Pending) return (ticket.grade, ticket.payout);

        Leg[] storage legs = placedLegs[id];
        bool pending;
        bool won;
        payout = ticket.stake;
        for (uint256 i; i < legs.length; ++i) {
            Grade leg = gradeLeg(legs[i]);
            if (leg == Grade.Lost) return (Grade.Lost, 0);
            if (leg == Grade.Pending) pending = true;
            if (leg == Grade.Won) {
                won = true;
                payout = _multiply(payout, legs[i].price);
            }
        }
        if (pending) return (Grade.Pending, 0);
        return (won ? Grade.Won : Grade.Void, payout);
    }

    function settle(uint256 id) external nonReentrant {
        Bet storage ticket = bets[id];
        if (ticket.grade != Grade.Pending) revert AlreadySettled();
        (Grade grade, uint256 payout) = currentGrade(id);
        if (grade == Grade.Pending) revert AwaitingResults();
        ticket.grade = grade;
        ticket.payout = uint128(payout);
        reserved -= ticket.potentialReturn;
        if (payout != 0) token.safeTransfer(ticket.bettor, payout);
        emit BetSettled(id, grade, payout);
    }

    function _openFixture(uint64 id) private view {
        if (id == 0) revert InvalidFixture();
        SportsHub.Fixture memory fixture = sports.fixture(id);
        if (fixture.result != SportsHub.Result.Pending || block.timestamp >= fixture.kickoff - 5 minutes) {
            revert MarketClosed(id);
        }
    }

    function _verifyLeg(Leg calldata leg) private view {
        _openFixture(leg.fixtureId);
        if (leg.price < MIN_PRICE || price[leg.fixtureId][leg.selection] != leg.price) {
            revert PriceChanged(leg.fixtureId, leg.selection);
        }
    }

    function _checkDistinctMarkets(Leg[] calldata legs) private pure {
        uint256[] memory keys = new uint256[](legs.length);
        for (uint256 i; i < legs.length; ++i) {
            Leg calldata leg = legs[i];
            uint16 group = FootballRules.selectionMarket(leg.selection);
            uint256 key = (uint256(leg.fixtureId) << 16) | group;
            for (uint256 j; j < i; ++j) {
                if (keys[j] == key) revert DuplicateMarket(leg.fixtureId, group);
            }
            keys[i] = key;
        }
    }

    function _validateStake(uint128 stake) private pure {
        if (stake < MIN_STAKE || stake > MAX_STAKE) revert StakeOutOfRange();
    }

    function _multiply(uint256 payout, uint32 odds) private pure returns (uint256) {
        return Math.min(Math.mulDiv(payout, odds, ONE), MAX_PAYOUT);
    }

    function _reserve(uint256 stake, uint256 payout) private {
        uint256 available = freeReserve() + stake;
        if (payout > available) revert InsufficientReserve(payout, available);
        reserved += payout;
        token.safeTransferFrom(msg.sender, address(this), stake);
    }

    function _record(uint128 stake, uint128 payout, uint256 legs) private returns (uint256 id) {
        id = ++betCount;
        bets[id] = Bet(msg.sender, Grade.Pending, stake, payout, 0);
        walletBets[msg.sender].push(id);
        emit BetPlaced(id, msg.sender, stake, payout, legs);
    }
}
