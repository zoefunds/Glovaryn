// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {FootballRules} from "./FootballRules.sol";

library ScoreModel {
    uint8 private constant SCORES = 17;
    uint256 private constant MARGIN_ADJUSTED_SCALE = 925_000;

    // Expected goals use thousandths. The shared exp(-mean) terms cancel in the ratio.
    function quote(uint16[] calldata picks, uint16 homeMean, uint16 awayMean) internal pure returns (uint32) {
        return quoteAtScore(picks, homeMean, awayMean, 0, 0);
    }

    function quoteAtScore(uint16[] calldata picks, uint16 homeMean, uint16 awayMean, uint8 homeGoals, uint8 awayGoals)
        internal pure returns (uint32)
    {
        (uint256[SCORES] memory home, uint256 homeTotal) = _weights(homeMean);
        (uint256[SCORES] memory away, uint256 awayTotal) = _weights(awayMean);
        uint16[] memory selections = picks;
        uint256 winning;
        for (uint8 h; h < SCORES; ++h) {
            for (uint8 a; a < SCORES; ++a) {
                if (FootballRules.wins(selections, homeGoals + h, awayGoals + a)) winning += home[h] * away[a];
            }
        }
        if (winning == 0) return 0;
        uint256 odds = homeTotal * awayTotal * MARGIN_ADJUSTED_SCALE / winning;
        if (odds < 1_010_000) return 0;
        return odds > 100_000_000 ? 100_000_000 : uint32(odds);
    }

    function _weights(uint16 mean) private pure returns (uint256[SCORES] memory weights, uint256 total) {
        weights[0] = 1e12;
        total = weights[0];
        for (uint8 goals = 1; goals < SCORES; ++goals) {
            weights[goals] = weights[goals - 1] * mean / (uint256(goals) * 1000);
            total += weights[goals];
        }
    }
}
