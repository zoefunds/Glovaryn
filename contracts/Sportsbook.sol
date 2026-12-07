// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SportsHub} from "./SportsHub.sol";
import {FootballRules} from "./FootballRules.sol";
import {ScoreModel} from "./ScoreModel.sol";

contract Sportsbook is ReentrancyGuard {
    string public constant BRAND = "Glovaryn";

    using SafeERC20 for IERC20;

    enum Grade { Pending, Won, Lost, Void, CashedOut }

    struct Offer {
        uint16 selection;
        uint32 price;
    }

    struct Leg {
        uint64 fixtureId;
        uint16 selection;
        uint32 price;
    }

    struct MatchGroup {
        uint64 fixtureId;
        uint16[] selections;
        uint32 price;
    }

    struct Goals {
        uint16 home;
        uint16 away;
    }

    struct Bet {
        address bettor;
        Grade grade;
        uint128 stake;
        uint256 potentialReturn;
        uint256 payout;
    }

    struct SystemReturn {
        uint256 remainder;
        uint256 payout;
        uint256 available;
    }

    struct CashoutState {
        uint256 credited;
        uint16 retired;
        uint8 partials;
        uint256 replacement;
    }

    uint32 public constant ONE = 1e6;
    uint32 public constant MIN_PRICE = 1_010_000;
    uint32 public constant MAX_PRICE = 100e6;
    uint256 public constant MIN_STAKE = 1e6;
    uint256 public constant MAX_STAKE = 100e6;
    uint256 public constant MAX_LEGS = 50;
    uint256 public constant MAX_SINGLES = 50;
    uint256 public constant MAX_SYSTEM_LEGS = 15;
    uint256 public constant MAX_GROUP_PICKS = 8;
    uint16 internal constant BPS = 10_000;
    uint256 private constant PROBABILITY_SCALE = 1e27;
    uint256 internal constant MIN_CASHOUT = 10_000;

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
    mapping(uint256 => uint8) private systemSizes;
    mapping(uint64 => Goals) private goalModels;
    mapping(uint256 => mapping(uint64 => uint16[])) private combinedSelections;
    mapping(uint256 => CashoutState) public cashouts;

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
    error CashoutUnavailable();
    error CashoutQuoteChanged();
    error CashoutExpired();

    event PricesPublished(uint64 indexed fixtureId, uint256 count);
    event BetPlaced(uint256 indexed betId, address indexed bettor, uint256 stake, uint256 potentialReturn, uint256 legs);
    event BetSettled(uint256 indexed betId, Grade grade, uint256 payout);
    event ReserveDeposited(address indexed account, uint256 value);
    event ReserveWithdrawn(address indexed account, uint256 value);
    event BetCashedOut(uint256 indexed id, uint256 amount, uint16 retired, uint16 remaining);
    event BetEdited(uint256 indexed original, uint256 indexed replacement, uint256 credit);

    constructor(SportsHub registry, IERC20 currency, address pricePublisher, address reserveTreasury) {
        if (address(registry).code.length == 0 || address(currency).code.length == 0 || pricePublisher == address(0) || reserveTreasury == address(0)
            || pricePublisher == reserveTreasury || registry.settlementSigner() == pricePublisher) revert Unauthorized();
        token = currency;
        sports = registry;
        publisher = pricePublisher;
        treasury = reserveTreasury;
    }

    function publishPrices(uint64 fixtureId, Offer[] calldata offers) external {
        _publish(fixtureId, offers, Goals(0, 0));
    }

    function publishModeledPrices(uint64 fixtureId, Offer[] calldata offers, Goals calldata goals) external {
        if (goals.home < 50 || goals.away < 50 || uint256(goals.home) + goals.away > 8000) revert InvalidOffer();
        _publish(fixtureId, offers, goals);
    }

    function _publish(uint64 fixtureId, Offer[] calldata offers, Goals memory goals) private {
        if (msg.sender != publisher) revert Unauthorized();
        if (fixtureId == 0) revert InvalidFixture();
        if (!_prematchOpen(sports.fixture(fixtureId))) revert MarketClosed(fixtureId);
        _storePrices(fixtureId, offers, goals, true);
    }

    function _storePrices(uint64 fixtureId, Offer[] calldata offers, Goals memory goals, bool preMatch) internal {
        if (offers.length > 64) revert InvalidOffer();
        goalModels[fixtureId] = goals;
        Offer[] storage previous = fixtureOffers[fixtureId];
        for (uint256 i; i < previous.length; ++i) delete price[fixtureId][previous[i].selection];
        delete fixtureOffers[fixtureId];

        uint16 last;
        for (uint256 i; i < offers.length; ++i) {
            Offer calldata offer = offers[i];
            if (offer.selection <= last || offer.price < MIN_PRICE || offer.price > MAX_PRICE
                || !_validOffer(preMatch, offer.selection)) revert InvalidOffer();
            fixtureOffers[fixtureId].push(offer);
            price[fixtureId][offer.selection] = offer.price;
            last = offer.selection;
        }
        emit PricesPublished(fixtureId, offers.length);
    }

    function _validOffer(bool, uint16 selection) internal pure virtual returns (bool) {
        return FootballRules.validSingle(selection);
    }

    function _selectionMarket(uint16 selection) internal pure virtual returns (uint16) {
        return FootballRules.selectionMarket(selection);
    }

    function offersFor(uint64 fixtureId) external view returns (Offer[] memory) {
        return fixtureOffers[fixtureId];
    }

    function goalModel(uint64 fixtureId) external view returns (Goals memory) {
        return goalModels[fixtureId];
    }

    function matchQuote(uint64 fixtureId, uint16[] calldata selections) public view returns (uint32) {
        if (!_marketOpen(fixtureId, sports.fixture(fixtureId))) return 0;
        if (selections.length == 1) return price[fixtureId][selections[0]];
        Goals memory goals = goalModels[fixtureId];
        if (selections.length < 2 || selections.length > MAX_GROUP_PICKS || goals.home == 0) return 0;
        uint16[] memory markets = new uint16[](selections.length);
        for (uint256 i; i < selections.length; ++i) {
            if (price[fixtureId][selections[i]] == 0) return 0;
            uint16 market = _selectionMarket(selections[i]);
            for (uint256 j; j < i; ++j) if (markets[j] == market) return 0;
            markets[i] = market;
        }
        return _combinedPrice(fixtureId, selections, goals);
    }

    function _combinedPrice(uint64, uint16[] calldata selections, Goals memory goals) internal view virtual returns (uint32) {
        return ScoreModel.quote(selections, goals.home, goals.away);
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
        id = _placeCombined(legs, stake, _verifiedReturn(legs, stake, freeReserve() + stake));
    }

    function _verifiedReturn(Leg[] calldata legs, uint128 stake, uint256 available) private view returns (uint256 payout) {
        uint32[] memory prices = _verifiedPrices(legs);
        payout = stake;
        for (uint256 i; i < prices.length; ++i) payout = _backedPayout(_multiply(payout, prices[i]), available);
    }

    function placeSystem(Leg[] calldata legs, uint8 size, uint128 stake) external nonReentrant returns (uint256 id) {
        if (size < 2 || size >= legs.length || legs.length > MAX_SYSTEM_LEGS) revert InvalidSlip();
        _validateStake(stake);
        uint32[] memory prices = _verifiedPrices(legs);
        id = _placeCombined(legs, stake, _systemPayout(prices, size, stake, freeReserve() + stake));
        systemSizes[id] = size;
    }

    function placeGroupedMultiple(MatchGroup[] calldata groups, uint128 stake) external nonReentrant returns (uint256 id) {
        if (groups.length == 0 || groups.length > MAX_LEGS) revert InvalidSlip();
        _validateStake(stake);
        uint256 payout = stake;
        uint256 available = freeReserve() + stake;
        uint256 pickCount;
        uint64 previous;
        for (uint256 i; i < groups.length; ++i) {
            MatchGroup calldata group = groups[i];
            if (group.fixtureId <= previous || group.selections.length == 0) revert InvalidSlip();
            previous = group.fixtureId;
            pickCount += group.selections.length;
            if (pickCount > MAX_LEGS) revert InvalidSlip();
            if (group.price < MIN_PRICE || matchQuote(group.fixtureId, group.selections) != group.price) {
                revert PriceChanged(group.fixtureId, group.selections[0]);
            }
            payout = _backedPayout(_multiply(payout, group.price), available);
        }
        if (pickCount < 2) revert InvalidSlip();
        _reserve(stake, payout);
        id = _record(stake, payout, pickCount);
        for (uint256 i; i < groups.length; ++i) {
            MatchGroup calldata group = groups[i];
            placedLegs[id].push(Leg(group.fixtureId, group.selections[0], group.price));
            if (group.selections.length > 1) combinedSelections[id][group.fixtureId] = group.selections;
        }
    }

    function _verifiedPrices(Leg[] calldata legs) private view returns (uint32[] memory prices) {
        prices = new uint32[](legs.length);
        uint64 previous;
        for (uint256 i; i < legs.length; ++i) {
            Leg calldata leg = legs[i];
            // Order by fixture ID and accept one independent price per fixture.
            if (leg.fixtureId <= previous) revert InvalidSlip();
            previous = leg.fixtureId;
            _verifyLeg(leg);
            prices[i] = leg.price;
        }
    }

    function _placeCombined(Leg[] calldata legs, uint128 stake, uint256 payout) private returns (uint256 id) {
        _reserve(stake, payout);
        return _recordCombined(legs, stake, payout);
    }

    function _recordCombined(Leg[] calldata legs, uint128 stake, uint256 payout) private returns (uint256 id) {
        id = _record(stake, payout, legs.length);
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
            uint256 id = _record(stake, payout, 1);
            placedLegs[id].push(legs[i]);
        }
        _reserve(splitTotal ? amount : uint256(amount) * count, totalPayout);
    }

    function ticketLegs(uint256 id) external view returns (Leg[] memory) {
        return placedLegs[id];
    }

    function ticketDetails(uint256 id) external view returns (Leg[] memory legs, uint8 size, uint16[][] memory groups) {
        legs = placedLegs[id];
        size = systemSizes[id];
        groups = new uint16[][](legs.length);
        for (uint256 i; i < legs.length; ++i) groups[i] = combinedSelections[id][legs[i].fixtureId];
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
        return _gradeLeg(0, leg);
    }

    function _gradeLeg(uint256 id, Leg memory leg) private view returns (Grade) {
        SportsHub.Fixture memory fixture = sports.fixture(leg.fixtureId);
        if (fixture.result == SportsHub.Result.Void) return Grade.Void;
        if (fixture.result == SportsHub.Result.Pending) {
            return block.timestamp >= uint256(fixture.kickoff) + 7 days ? Grade.Void : Grade.Pending;
        }
        uint16[] storage selections = combinedSelections[id][leg.fixtureId];
        return _gradeCompleted(leg, selections, fixture);
    }

    function _gradeCompleted(Leg memory leg, uint16[] storage selections, SportsHub.Fixture memory fixture) internal view virtual returns (Grade) {
        if (selections.length > 0) return FootballRules.wins(selections, fixture.homeGoals, fixture.awayGoals) ? Grade.Won : Grade.Lost;
        return FootballRules.winsSingle(leg.selection, fixture.homeGoals, fixture.awayGoals) ? Grade.Won : Grade.Lost;
    }

    function currentGrade(uint256 id) public view returns (Grade grade, uint256 payout) {
        Bet storage ticket = bets[id];
        if (ticket.bettor == address(0)) revert UnknownBet();
        if (ticket.grade != Grade.Pending) return (ticket.grade, ticket.payout);

        Leg[] storage legs = placedLegs[id];
        uint8 size = systemSizes[id];
        if (size != 0) return _gradeSystem(legs, size, ticket.stake, ticket.potentialReturn);
        bool pending;
        bool won;
        payout = ticket.stake;
        for (uint256 i; i < legs.length; ++i) {
            Grade leg = _gradeLeg(id, legs[i]);
            if (leg == Grade.Lost) return (Grade.Lost, 0);
            if (leg == Grade.Pending) pending = true;
            if (leg == Grade.Won) {
                won = true;
                payout = _multiply(payout, legs[i].price);
            }
        }
        if (pending) return (Grade.Pending, 0);
        return (won ? Grade.Won : Grade.Void, _remainingValue(id, payout));
    }

    function _gradeSystem(Leg[] storage legs, uint8 size, uint128 stake, uint256 backing) private view returns (Grade, uint256) {
        uint32[] memory prices = new uint32[](legs.length);
        uint256 viable = legs.length;
        bool pending;
        bool won;
        for (uint256 i; i < legs.length; ++i) {
            Grade grade = gradeLeg(legs[i]);
            if (grade == Grade.Lost) --viable;
            else if (grade == Grade.Pending) pending = true;
            else if (grade == Grade.Void) prices[i] = ONE;
            else {
                won = true;
                prices[i] = legs[i].price;
            }
        }
        if (viable < size) return (Grade.Lost, 0);
        if (pending) return (Grade.Pending, 0);
        return (won ? Grade.Won : Grade.Void, _systemPayout(prices, size, stake, backing));
    }

    function _systemPayout(uint32[] memory prices, uint8 size, uint256 stake, uint256 backing) private pure returns (uint256) {
        uint256 count = 1;
        for (uint256 i; i < size; ++i) count = count * (prices.length - i) / (i + 1);
        uint256 share = stake / count;
        SystemReturn memory result = SystemReturn(stake % count, 0, backing);
        _sumCombinations(prices, 0, size, share, share + 1, result);
        return result.payout;
    }

    // The first combinations in fixture order receive the remainder in micro-zUSDC.
    function _sumCombinations(
        uint32[] memory prices, uint256 start, uint256 remaining, uint256 low, uint256 high, SystemReturn memory result
    ) private pure {
        // At most 6,435 combinations of at most 15 multipliers of 100 fit in uint256 at the maximum stake.
        unchecked {
            if (remaining == 0) {
                uint256 payout = low;
                if (result.remainder != 0) {
                    --result.remainder;
                    payout = high;
                }
                result.payout = _backedPayout(result.payout + payout, result.available);
                return;
            }
            uint256 end = prices.length - remaining;
            for (uint256 i = start; i <= end; ++i) {
                uint32 odds = prices[i];
                _sumCombinations(prices, i + 1, remaining - 1, low * odds / ONE, high * odds / ONE, result);
            }
        }
    }

    function settle(uint256 id) external nonReentrant {
        Bet storage ticket = bets[id];
        if (ticket.grade != Grade.Pending) revert AlreadySettled();
        (Grade grade, uint256 payout) = currentGrade(id);
        if (grade == Grade.Pending) revert AwaitingResults();
        ticket.grade = grade;
        ticket.payout = payout;
        reserved -= _remainingValue(id, ticket.potentialReturn);
        _clearCashoutRule(id);
        if (payout != 0) token.safeTransfer(ticket.bettor, payout);
        emit BetSettled(id, grade, payout);
    }

    function _remainingValue(uint256 id, uint256 fullValue) internal view returns (uint256) {
        return Math.mulDiv(fullValue, BPS - cashouts[id].retired, BPS);
    }

    function cashoutQuote(uint256 id, uint16 fraction) public view returns (uint256 amount, uint16 units) {
        Bet storage ticket = bets[id];
        if (ticket.bettor == address(0) || ticket.grade != Grade.Pending || systemSizes[id] != 0 || fraction == 0 || fraction > BPS) return (0, 0);
        Leg[] storage legs = placedLegs[id];
        CashoutState memory state = cashouts[id];
        if (fraction < BPS && state.partials >= (legs.length == 1 ? 10 : 5)) return (0, 0);
        uint256 remaining = BPS - state.retired;
        units = uint16(remaining * fraction / BPS);
        if (units == 0) return (0, 0);

        (uint256 potential, uint256 probability) = _cashoutValue(id, ticket.stake, legs);
        uint256 grossValue = Math.mulDiv(potential, probability, PROBABILITY_SCALE);
        amount = Math.mulDiv(Math.mulDiv(grossValue, 9700, BPS), units, BPS);
        if (amount < MIN_CASHOUT) return (0, 0);
    }

    function _cashoutValue(uint256 id, uint256 stake, Leg[] storage legs) private view returns (uint256 potential, uint256 probability) {
        potential = stake;
        probability = PROBABILITY_SCALE;
        bool pending;
        for (uint256 i; i < legs.length; ++i) {
            Leg memory leg = legs[i];
            uint16[] storage selections = combinedSelections[id][leg.fixtureId];
            if (selections.length != 0) return (0, 0);
            SportsHub.Fixture memory fixture = sports.fixture(leg.fixtureId);
            if (fixture.result == SportsHub.Result.Void ||
                (fixture.result == SportsHub.Result.Pending && block.timestamp >= uint256(fixture.kickoff) + 7 days)) continue;
            if (fixture.result == SportsHub.Result.Complete) {
                Grade grade = _gradeCompleted(leg, selections, fixture);
                if (grade == Grade.Void) continue;
                if (grade != Grade.Won) return (0, 0);
            } else {
                uint32 currentPrice = price[leg.fixtureId][leg.selection];
                if (!_marketOpen(leg.fixtureId, fixture) || currentPrice < MIN_PRICE) return (0, 0);
                pending = true;
                probability = probability * ONE / currentPrice;
            }
            potential = _multiply(potential, leg.price);
        }
        if (!pending) return (0, 0);
    }

    function cashout(uint256 id, uint16 fraction, uint16 expectedUnits, uint256 minimum, uint64 deadline) external nonReentrant {
        uint256 amount = _retire(id, fraction, expectedUnits, minimum, deadline);
        token.safeTransfer(msg.sender, amount);
    }

    function editBet(uint256 original, Leg[] calldata legs, uint128 stake, uint16 expectedUnits, uint256 minimum, uint64 deadline) external nonReentrant returns (uint256 replacement) {
        if (legs.length == 0 || legs.length > MAX_LEGS) revert InvalidSlip();
        _validateStake(stake);
        if (stake < _remainingValue(original, bets[original].stake)) revert StakeOutOfRange();
        uint256 credit = _retire(original, BPS, expectedUnits, minimum, deadline);
        uint256 payout = _verifiedReturn(legs, stake, freeReserve() - credit + stake);
        if (stake >= credit) {
            _reserve(stake - credit, payout);
        } else {
            uint256 refund = credit - stake;
            uint256 free = freeReserve();
            if (refund + payout > free) revert InsufficientReserve(refund + payout, free);
            reserved += payout;
            token.safeTransfer(msg.sender, refund);
        }
        replacement = _recordCombined(legs, stake, payout);
        cashouts[original].replacement = replacement;
        emit BetEdited(original, replacement, credit);
    }

    function _retire(uint256 id, uint16 fraction, uint16 expectedUnits, uint256 minimum, uint64 deadline) private returns (uint256 amount) {
        if (bets[id].bettor != msg.sender) revert Unauthorized();
        if (block.timestamp > deadline) revert CashoutExpired();
        uint16 units;
        (amount, units) = cashoutQuote(id, fraction);
        if (amount == 0) revert CashoutUnavailable();
        if (units != expectedUnits || amount < minimum) revert CashoutQuoteChanged();
        _applyCashout(id, amount, units);
    }

    function _supportsCashout(uint256 id) internal view returns (bool) {
        if (systemSizes[id] != 0) return false;
        Leg[] storage legs = placedLegs[id];
        for (uint256 i; i < legs.length; ++i) {
            if (combinedSelections[id][legs[i].fixtureId].length != 0) return false;
        }
        return true;
    }

    function _applyCashout(uint256 id, uint256 amount, uint16 units) internal {
        Bet storage ticket = bets[id];
        CashoutState storage state = cashouts[id];
        uint256 oldLiability = _remainingValue(id, ticket.potentialReturn);
        state.retired += units;
        state.credited += amount;
        reserved -= oldLiability - _remainingValue(id, ticket.potentialReturn);
        _clearCashoutRule(id);
        uint16 remaining = BPS - state.retired;
        if (remaining == 0) {
            ticket.grade = Grade.CashedOut;
            ticket.payout = state.credited;
            emit BetSettled(id, Grade.CashedOut, ticket.payout);
        } else {
            ++state.partials;
        }
        emit BetCashedOut(id, amount, units, remaining);
    }

    function _clearCashoutRule(uint256) internal virtual {}

    function ticketOutcome(uint256 id) external view returns (Grade grade, uint256 payout, CashoutState memory cashoutState) {
        (grade, payout) = currentGrade(id);
        return (grade, payout, cashouts[id]);
    }

    function _openFixture(uint64 id) private view {
        if (id == 0) revert InvalidFixture();
        if (!_marketOpen(id, sports.fixture(id))) revert MarketClosed(id);
    }

    function _marketOpen(uint64, SportsHub.Fixture memory fixture) internal view virtual returns (bool) {
        return _prematchOpen(fixture);
    }

    function _prematchOpen(SportsHub.Fixture memory fixture) private view returns (bool) {
        return fixture.result == SportsHub.Result.Pending && block.timestamp < fixture.kickoff - 5 minutes;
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
            uint16 group = _selectionMarket(leg.selection);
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
        return Math.mulDiv(payout, odds, ONE);
    }

    function _backedPayout(uint256 payout, uint256 available) private pure returns (uint256) {
        if (payout > available) revert InsufficientReserve(payout, available);
        return payout;
    }

    function _reserve(uint256 stake, uint256 payout) private {
        uint256 available = freeReserve() + stake;
        if (payout > available) revert InsufficientReserve(payout, available);
        reserved += payout;
        if (stake != 0) token.safeTransferFrom(msg.sender, address(this), stake);
    }

    function _record(uint128 stake, uint256 payout, uint256 legs) private returns (uint256 id) {
        id = ++betCount;
        bets[id] = Bet(msg.sender, Grade.Pending, stake, payout, 0);
        walletBets[msg.sender].push(id);
        emit BetPlaced(id, msg.sender, stake, payout, legs);
    }
}
