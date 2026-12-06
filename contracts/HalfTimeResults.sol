// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {SportsHub} from "./SportsHub.sol";

contract HalfTimeResults {
    struct Score {
        bytes32 resolutionTx;
        uint8 homeGoals;
        uint8 awayGoals;
    }

    SportsHub public immutable sports;
    mapping(uint256 => Score) public scores;
    mapping(bytes32 => bool) public usedResolution;

    error Unauthorized();
    error InvalidRegistry();
    error InvalidDecision();
    error WrongSettlementWindow();
    error AlreadyCertified();

    event HalfTimeCertified(uint256 indexed fixtureId, bytes32 indexed resolutionTx, bytes32 regulationTx, uint8 homeGoals, uint8 awayGoals);

    constructor(SportsHub registry) {
        if (address(registry).code.length == 0) revert InvalidRegistry();
        sports = registry;
    }

    function certify(
        uint256 id, bytes32 rules, uint8 homeHalf, uint8 awayHalf, uint8 homeFinal, uint8 awayFinal, bytes32 resolutionTx
    ) external {
        if (msg.sender != sports.settlementSigner()) revert Unauthorized();
        if (scores[id].resolutionTx != bytes32(0)) revert AlreadyCertified();
        SportsHub.Fixture memory fixture = sports.fixture(id);
        if (block.timestamp >= uint256(fixture.kickoff) + sports.GRACE()) revert WrongSettlementWindow();
        if (fixture.result != SportsHub.Result.Complete ||
            homeFinal != fixture.homeGoals || awayFinal != fixture.awayGoals || homeHalf > homeFinal || awayHalf > awayFinal ||
            rules != sports.fixtureHash(id) || resolutionTx == bytes32(0) || usedResolution[resolutionTx] ||
            sports.usedResolution(resolutionTx)) revert InvalidDecision();

        usedResolution[resolutionTx] = true;
        scores[id] = Score(resolutionTx, homeHalf, awayHalf);
        emit HalfTimeCertified(id, resolutionTx, fixture.resolutionTx, homeHalf, awayHalf);
    }
}
