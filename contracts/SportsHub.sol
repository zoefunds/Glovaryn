// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PoolLedger} from "./PoolLedger.sol";
import {FootballRules} from "./FootballRules.sol";

contract SportsHub is PoolLedger {
    string public constant BRAND = "Glovaryn";

    enum Result { Pending, Complete, Void }

    struct Fixture {
        uint64 kickoff;
        uint64 eventId;
        uint32 homeId;
        uint32 awayId;
        uint8 league;
        string home;
        string away;
        Result result;
        uint8 homeGoals;
        uint8 awayGoals;
        bytes32 resolutionTx;
    }

    uint256 public constant EARLIEST_RESULT = 90 minutes;
    uint64 public constant KICKOFF_BUFFER = 5 minutes;
    uint8 public constant COMPETITION_COUNT = 40;
    address public immutable fixtureRegistrar;
    uint256 public fixtureCount;
    mapping(uint256 => Fixture) private fixtures;
    mapping(uint256 => uint256[]) private fixtureMarkets;
    mapping(bytes32 => uint256) public existingFixture;
    mapping(bytes32 => uint256) public existingOffer;
    mapping(uint256 => uint256) public fixtureOf;
    mapping(uint256 => uint16[]) private marketLegs;

    error InvalidFixture();
    event FixtureRegistered(uint256 indexed id, uint8 indexed league, uint64 indexed eventId, uint64 kickoff, uint32 homeId, uint32 awayId);
    event OfferCreated(uint256 indexed marketId, uint256 indexed fixtureId, uint16[] legs);
    event FixtureCertified(uint256 indexed fixtureId, Result result, uint8 homeGoals, uint8 awayGoals, bytes32 indexed resolutionTx);

    constructor(IERC20 currency, address signer, address registrar) PoolLedger(currency, signer) {
        if (registrar == address(0) || registrar == signer) revert InvalidFixture();
        fixtureRegistrar = registrar;
    }

    function registerFixture(uint8 league, uint64 eventId, uint64 kickoff, uint32 homeId, uint32 awayId, string calldata home, string calldata away) external returns (uint256 id) {
        if (msg.sender != fixtureRegistrar) revert Unauthorized();
        if (league >= COMPETITION_COUNT || eventId == 0 || homeId == 0 || awayId == 0 || homeId == awayId) revert InvalidFixture();
        if (kickoff < block.timestamp + 10 minutes + KICKOFF_BUFFER || kickoff > block.timestamp + 30 days) revert InvalidRules();
        if (bytes(home).length == 0 || bytes(home).length > 64 || bytes(away).length == 0 || bytes(away).length > 64) revert InvalidFixture();
        bytes32 key = keccak256(abi.encode(league, eventId));
        if (existingFixture[key] != 0) revert AlreadyExists(existingFixture[key]);
        id = ++fixtureCount;
        existingFixture[key] = id;
        Fixture storage f = fixtures[id];
        f.kickoff = kickoff;
        f.eventId = eventId;
        f.homeId = homeId;
        f.awayId = awayId;
        f.league = league;
        f.home = home;
        f.away = away;
        emit FixtureRegistered(id, league, eventId, kickoff, homeId, awayId);
    }

    function createOffer(uint256 fixtureId, uint16[] calldata legs) external returns (uint256 id) {
        return _createOffer(fixtureId, legs);
    }

    function createOffers(uint256 fixtureId, uint16[][] calldata selections) external {
        if (selections.length == 0 || selections.length > 24) revert InvalidRules();
        for (uint256 i; i < selections.length; ++i) {
            _createOffer(fixtureId, selections[i]);
        }
    }

    function _createOffer(uint256 fixtureId, uint16[] calldata legs) private returns (uint256 id) {
        Fixture storage f = _fixture(fixtureId);
        if (f.kickoff < block.timestamp + 10 minutes + KICKOFF_BUFFER) revert MarketClosed();
        FootballRules.validate(legs);
        bytes32 key = keccak256(abi.encode(fixtureId, legs));
        if (existingOffer[key] != 0) revert AlreadyExists(existingOffer[key]);
        id = _openMarket(f.kickoff, f.kickoff - KICKOFF_BUFFER);
        existingOffer[key] = id;
        fixtureOf[id] = fixtureId;
        fixtureMarkets[fixtureId].push(id);
        marketLegs[id] = legs;
        emit OfferCreated(id, fixtureId, legs);
    }

    function fixture(uint256 id) external view returns (Fixture memory) {
        return _fixture(id);
    }

    function fixtureMarketCount(uint256 id) external view returns (uint256) {
        return fixtureMarkets[id].length;
    }

    function fixtureMarket(uint256 id, uint256 index) external view returns (uint256) {
        return fixtureMarkets[id][index];
    }

    function legsFor(uint256 id) external view returns (uint16[] memory) {
        _market(id);
        return marketLegs[id];
    }

    function fixtureHash(uint256 id) public view returns (bytes32) {
        Fixture storage f = _fixture(id);
        return keccak256(abi.encode(block.chainid, address(this), id, f.league, f.eventId, f.kickoff, f.homeId, f.awayId));
    }

    function rulesHash(uint256 id) public view returns (bytes32) {
        _market(id);
        return keccak256(abi.encode(fixtureHash(fixtureOf[id]), id, marketLegs[id]));
    }

    function certifyFixture(uint256 id, bytes32 rules, Result result, uint8 homeGoals, uint8 awayGoals, bytes32 resolutionTx) external {
        if (msg.sender != settlementSigner) revert Unauthorized();
        Fixture storage f = _fixture(id);
        if (f.result != Result.Pending) revert MarketSettled();
        if (block.timestamp < uint256(f.kickoff) + EARLIEST_RESULT || block.timestamp >= uint256(f.kickoff) + GRACE) {
            revert WrongSettlementWindow();
        }
        if (rules != fixtureHash(id) || resolutionTx == bytes32(0) || usedResolution[resolutionTx]) revert InvalidDecision();
        if (result == Result.Pending || homeGoals > 99 || awayGoals > 99) revert InvalidDecision();
        if (result == Result.Void && (homeGoals != 0 || awayGoals != 0)) revert InvalidDecision();

        usedResolution[resolutionTx] = true;
        f.result = result;
        f.homeGoals = homeGoals;
        f.awayGoals = awayGoals;
        f.resolutionTx = resolutionTx;
        emit FixtureCertified(id, result, homeGoals, awayGoals, resolutionTx);
    }

    function applyResult(uint256 id) public {
        Market storage m = _market(id);
        if (m.outcome != Outcome.Pending) revert MarketSettled();
        Fixture storage f = fixtures[fixtureOf[id]];
        if (f.result == Result.Pending) {
            if (block.timestamp < uint256(f.kickoff) + GRACE) revert WrongSettlementWindow();
            _settle(id, m, Outcome.Refund, bytes32(0));
            return;
        }
        Outcome result = f.result == Result.Void
            ? Outcome.Refund
            : FootballRules.wins(marketLegs[id], f.homeGoals, f.awayGoals) ? Outcome.Yes : Outcome.No;
        _settle(id, m, result, f.resolutionTx);
    }

    function applyResults(uint256[] calldata ids) external {
        if (ids.length > 24) revert InvalidRules();
        for (uint256 i; i < ids.length; ++i) {
            if (_market(ids[i]).outcome == Outcome.Pending) applyResult(ids[i]);
        }
    }

    function _fixture(uint256 id) private view returns (Fixture storage f) {
        f = fixtures[id];
        if (f.eventId == 0) revert InvalidFixture();
    }
}
