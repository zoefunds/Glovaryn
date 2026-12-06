// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {FootballRules} from "./FootballRules.sol";
import {ScoreModel} from "./ScoreModel.sol";
import {Sportsbook} from "./Sportsbook.sol";
import {SportsHub} from "./SportsHub.sol";

contract LiveSportsbook is Sportsbook {
    struct LiveState {
        uint64 observedAt;
        uint16 elapsed;
        uint8 homeGoals;
        uint8 awayGoals;
        bool trading;
    }

    uint256 private constant LIVE_QUOTE_LIFETIME = 45 seconds;
    uint256 private constant LIVE_WINDOW = 2 hours;
    uint256 private constant LIVE_CLOCK_LIMIT = 90 minutes;
    mapping(uint64 => LiveState) public liveState;

    error InvalidLiveObservation();
    event LivePricesPublished(uint64 indexed fixtureId, uint64 observedAt, uint16 elapsed, uint8 homeGoals, uint8 awayGoals);
    event LivePricesSuspended(uint64 indexed fixtureId, uint64 observedAt);

    constructor(SportsHub registry, IERC20 currency, address pricePublisher, address reserveTreasury)
        Sportsbook(registry, currency, pricePublisher, reserveTreasury) {}

    function publishLivePrices(uint64 id, uint64 observedAt, uint16 elapsed, uint8 homeGoals, uint8 awayGoals,
        Offer[] calldata offers, Goals calldata remainingGoals) external
    {
        if (msg.sender != publisher) revert Unauthorized();
        SportsHub.Fixture memory fixture = sports.fixture(id);
        LiveState memory previous = liveState[id];
        if (!_inLiveWindow(fixture) || observedAt < fixture.kickoff || observedAt <= previous.observedAt ||
            observedAt > block.timestamp || block.timestamp - observedAt >= LIVE_QUOTE_LIFETIME ||
            (previous.observedAt != 0 && elapsed <= previous.elapsed) || elapsed >= LIVE_CLOCK_LIMIT ||
            uint256(elapsed) > observedAt - fixture.kickoff + 30 seconds ||
            homeGoals > 99 || awayGoals > 99) revert InvalidLiveObservation();
        if (offers.length == 0 || offers.length > 64 || remainingGoals.home == 0 || remainingGoals.away == 0 ||
            uint256(remainingGoals.home) + remainingGoals.away > 8000) revert InvalidOffer();
        for (uint256 i; i < offers.length; ++i) {
            if (!FootballRules.stillOpen(offers[i].selection, homeGoals, awayGoals)) revert InvalidOffer();
        }

        liveState[id] = LiveState(observedAt, elapsed, homeGoals, awayGoals, true);
        _storePrices(id, offers, remainingGoals);
        emit LivePricesPublished(id, observedAt, elapsed, homeGoals, awayGoals);
    }

    function suspendLivePrices(uint64 id, uint64 observedAt) external {
        if (msg.sender != publisher) revert Unauthorized();
        SportsHub.Fixture memory fixture = sports.fixture(id);
        LiveState storage state = liveState[id];
        if (observedAt < fixture.kickoff || observedAt < state.observedAt || observedAt > block.timestamp) revert InvalidLiveObservation();
        state.observedAt = observedAt;
        state.trading = false;
        emit LivePricesSuspended(id, observedAt);
    }

    function liveOpen(uint64 id) external view returns (bool) {
        return _inLiveWindow(sports.fixture(id)) && _fresh(liveState[id]);
    }

    function matchQuote(uint64 id, uint16[] calldata selections) public view override returns (uint32) {
        if (!_marketOpen(id, sports.fixture(id))) return 0;
        return super.matchQuote(id, selections);
    }

    function _marketOpen(uint64 id, SportsHub.Fixture memory fixture) internal view override returns (bool) {
        return super._marketOpen(id, fixture) || (_inLiveWindow(fixture) && _fresh(liveState[id]));
    }

    function _combinedPrice(uint64 id, uint16[] calldata selections, Goals memory goals) internal view override returns (uint32) {
        LiveState memory state = liveState[id];
        return ScoreModel.quoteAtScore(selections, goals.home, goals.away, state.homeGoals, state.awayGoals);
    }

    function _inLiveWindow(SportsHub.Fixture memory fixture) private view returns (bool) {
        return fixture.result == SportsHub.Result.Pending && block.timestamp >= fixture.kickoff &&
            block.timestamp < uint256(fixture.kickoff) + LIVE_WINDOW;
    }

    function _fresh(LiveState memory state) private view returns (bool) {
        return state.trading && block.timestamp < uint256(state.observedAt) + LIVE_QUOTE_LIFETIME &&
            uint256(state.elapsed) + block.timestamp - state.observedAt < LIVE_CLOCK_LIMIT;
    }
}
