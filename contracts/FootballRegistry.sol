// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

contract FootballRegistry {
    string public constant BRAND = "Glovaryn";
    uint8 public constant COMPETITION_COUNT = 40;
    uint64 public constant KICKOFF_BUFFER = 5 minutes;
    uint256 public constant EARLIEST_RESULT = 90 minutes;
    uint256 public constant GRACE = 7 days;

    enum Result { Pending, Complete, Void }

    // Field order is part of the fixture ABI used by the sportsbooks and results contract.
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

    address public immutable settlementSigner;
    address public immutable fixtureRegistrar;
    uint256 public fixtureCount;
    mapping(uint256 => Fixture) private fixtures;
    mapping(bytes32 => uint256) public existingFixture;
    mapping(bytes32 => bool) public usedResolution;

    error Unauthorized();
    error InvalidFixture();
    error InvalidRules();
    error AlreadyExists(uint256 id);
    error FixtureDecided();
    error WrongSettlementWindow();
    error InvalidDecision();

    event FixtureRegistered(uint256 indexed id, uint8 indexed league, uint64 indexed eventId, uint64 kickoff, uint32 homeId, uint32 awayId);
    event FixtureCertified(uint256 indexed fixtureId, Result result, uint8 homeGoals, uint8 awayGoals, bytes32 indexed resolutionTx);

    constructor(address signer, address registrar) {
        if (signer == address(0) || registrar == address(0) || signer == registrar) revert InvalidRules();
        settlementSigner = signer;
        fixtureRegistrar = registrar;
    }

    function registerFixture(
        uint8 league, uint64 eventId, uint64 kickoff, uint32 homeId, uint32 awayId, string calldata home, string calldata away
    ) external returns (uint256 id) {
        if (msg.sender != fixtureRegistrar) revert Unauthorized();
        if (league >= COMPETITION_COUNT || eventId == 0 || homeId == 0 || awayId == 0 || homeId == awayId) revert InvalidFixture();
        if (kickoff < block.timestamp + 10 minutes + KICKOFF_BUFFER || kickoff > block.timestamp + 30 days) revert InvalidRules();
        if (bytes(home).length == 0 || bytes(home).length > 64 || bytes(away).length == 0 || bytes(away).length > 64) revert InvalidFixture();
        bytes32 key = keccak256(abi.encode(league, eventId));
        uint256 existing = existingFixture[key];
        if (existing != 0) revert AlreadyExists(existing);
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

    function fixture(uint256 id) external view returns (Fixture memory) {
        return _fixture(id);
    }

    function fixtureHash(uint256 id) public view returns (bytes32) {
        Fixture storage f = _fixture(id);
        return keccak256(abi.encode(block.chainid, address(this), id, f.league, f.eventId, f.kickoff, f.homeId, f.awayId));
    }

    function certifyFixture(
        uint256 id, bytes32 rules, Result result, uint8 homeGoals, uint8 awayGoals, bytes32 resolutionTx
    ) external {
        if (msg.sender != settlementSigner) revert Unauthorized();
        Fixture storage f = _fixture(id);
        if (f.result != Result.Pending) revert FixtureDecided();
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

    function _fixture(uint256 id) private view returns (Fixture storage f) {
        f = fixtures[id];
        if (f.eventId == 0) revert InvalidFixture();
    }
}
