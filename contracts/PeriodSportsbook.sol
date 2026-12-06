// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {FootballRules} from "./FootballRules.sol";
import {HalfTimeResults} from "./HalfTimeResults.sol";
import {LiveSportsbook} from "./LiveSportsbook.sol";
import {PeriodPrices} from "./PeriodPrices.sol";
import {SportsHub} from "./SportsHub.sol";

contract PeriodSportsbook is LiveSportsbook {
    HalfTimeResults public immutable halfTimeResults;
    PeriodPrices public immutable periodPrices;

    constructor(SportsHub registry, IERC20 currency, address pricePublisher, address reserveTreasury,
        HalfTimeResults results, PeriodPrices model) LiveSportsbook(registry, currency, pricePublisher, reserveTreasury)
    {
        if (address(results.sports()) != address(registry) || address(model).code.length == 0) revert InvalidFixture();
        halfTimeResults = results;
        periodPrices = model;
    }

    function _validOffer(bool preMatch, uint16 selection) internal pure override returns (bool) {
        if (selection < 800) return FootballRules.validSingle(selection);
        return preMatch && selection < 1000 && FootballRules.validSingle(selection - 700);
    }

    function _selectionMarket(uint16 selection) internal pure override returns (uint16) {
        if (selection < 800) return FootballRules.selectionMarket(selection);
        return FootballRules.selectionMarket(selection - 700) + 700;
    }

    function _combinedPrice(uint64 id, uint16[] calldata selections, Goals memory goals) internal view override returns (uint32) {
        LiveState memory state = liveState[id];
        return periodPrices.quote(selections, goals.home, goals.away, state.homeGoals, state.awayGoals);
    }

    function _gradeCompleted(Leg memory leg, uint16[] storage selections, SportsHub.Fixture memory fixture) internal view override returns (Grade) {
        // In a same-match group, a missing period verdict voids the group at the refund deadline.
        bool hasHalf = leg.selection >= 800;
        for (uint256 i; !hasHalf && i < selections.length; ++i) hasHalf = selections[i] >= 800;
        uint8[4] memory goals = [fixture.homeGoals, fixture.awayGoals, 0, 0];
        if (hasHalf) {
            bytes32 resolution;
            (resolution, goals[2], goals[3]) = halfTimeResults.scores(leg.fixtureId);
            if (resolution == bytes32(0)) return block.timestamp >= uint256(fixture.kickoff) + 7 days ? Grade.Void : Grade.Pending;
        }
        return periodPrices.wins(leg.selection, selections, goals) ? Grade.Won : Grade.Lost;
    }
}
