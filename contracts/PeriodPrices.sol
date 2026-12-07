// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {FootballRules} from "./FootballRules.sol";
import {FootballPeriods} from "./FootballPeriods.sol";
import {ScoreModel} from "./ScoreModel.sol";

contract PeriodPrices {
    uint8 private constant SCORES = 17;
    uint256 private constant OUTCOMES = 289;
    struct PeriodWeights {
        uint256[SCORES] homeFirst;
        uint256[SCORES] awayFirst;
        uint256[SCORES] homeSecond;
        uint256[SCORES] awaySecond;
    }

    function wins(uint16 selection, uint16[] calldata group, uint8[4] calldata goals) external pure returns (bool) {
        if (group.length == 0) return _wins(selection, goals);
        for (uint256 i; i < group.length; ++i) if (!_wins(group[i], goals)) return false;
        return true;
    }

    function _wins(uint16 selection, uint8[4] calldata goals) private pure returns (bool) {
        uint16 pick = FootballPeriods.normalize(selection);
        if (!FootballRules.validSingle(pick)) return false;
        uint8 period = FootballPeriods.period(selection);
        if (period == 0) return FootballRules.winsSingle(pick, goals[0], goals[1]);
        if (period == 1) return FootballRules.winsSingle(pick, goals[2], goals[3]);
        return FootballRules.winsSingle(pick, goals[0] - goals[2], goals[1] - goals[3]);
    }

    function quote(uint16[] calldata selections, uint16 homeMean, uint16 awayMean, uint8 homeGoals, uint8 awayGoals)
        external pure returns (uint32)
    {
        if (selections.length == 0 || selections.length > 8 || uint256(homeMean) + awayMean > 8000 ||
            homeGoals > 99 || awayGoals > 99) return 0;
        uint16[8][3] memory picks;
        uint256[3] memory counts;
        for (uint256 i; i < selections.length; ++i) {
            uint16 selection = selections[i];
            uint8 period = FootballPeriods.period(selection);
            uint16 pick = FootballPeriods.normalize(selection);
            if (!FootballRules.validSingle(pick)) return 0;
            picks[period][counts[period]++] = pick;
        }
        if (counts[1] == 0 && counts[2] == 0) return ScoreModel.quoteAtScore(selections, homeMean, awayMean, homeGoals, awayGoals);
        if (homeGoals != 0 || awayGoals != 0) return 0;

        // Split each pre-match goal mean into first-half and second-half rates.
        // Using the sum of the two period scores preserves their correlation with full time.
        uint16 homeFirst = uint16(uint256(homeMean) * 45 / 100);
        uint16 awayFirst = uint16(uint256(awayMean) * 45 / 100);
        PeriodWeights memory weights = PeriodWeights(_weights(homeFirst), _weights(awayFirst),
            _weights(homeMean - homeFirst), _weights(awayMean - awayFirst));
        bool[OUTCOMES][3] memory winsByPeriod;
        for (uint256 period; period < 3; ++period) {
            winsByPeriod[period] = _winningScores(picks[period], counts[period]);
        }
        uint256 winning = _weightedWins(winsByPeriod, weights);
        if (winning == 0) return 0;
        uint256 total = _total(weights.homeFirst, weights.homeSecond) * _total(weights.awayFirst, weights.awaySecond);
        uint256 odds = total * 925_000 / winning;
        if (odds < 1_010_000) return 0;
        return odds > 100_000_000 ? 100_000_000 : uint32(odds);
    }

    function _weightedWins(bool[OUTCOMES][3] memory winsByPeriod, PeriodWeights memory weights)
        private pure returns (uint256 winning)
    {
        for (uint256 h; h < SCORES && weights.homeFirst[h] != 0; ++h) {
            for (uint256 a; a < SCORES && weights.awayFirst[a] != 0; ++a) {
                if (!winsByPeriod[1][h * SCORES + a]) continue;
                uint256 afterHalf;
                for (uint256 h2; h + h2 < SCORES && weights.homeSecond[h2] != 0; ++h2) {
                    uint256 row = (h + h2) * SCORES + a;
                    for (uint256 a2; a + a2 < SCORES && weights.awaySecond[a2] != 0; ++a2) {
                        if (winsByPeriod[0][row + a2] && winsByPeriod[2][h2 * SCORES + a2]) {
                            afterHalf += weights.homeSecond[h2] * weights.awaySecond[a2];
                        }
                    }
                }
                winning += weights.homeFirst[h] * weights.awayFirst[a] * afterHalf;
            }
        }
    }

    function _winningScores(uint16[8] memory picks, uint256 count) private pure returns (bool[OUTCOMES] memory accepted) {
        for (uint8 h; h < SCORES; ++h) {
            for (uint8 a; a < SCORES; ++a) {
                uint256 i;
                for (; i < count; ++i) {
                    if (!FootballRules.winsSingle(picks[i], h, a)) break;
                }
                accepted[uint256(h) * SCORES + a] = i == count;
            }
        }
    }

    function _weights(uint16 mean) private pure returns (uint256[SCORES] memory weights) {
        weights[0] = 1e12;
        for (uint256 i = 1; i < SCORES && weights[i - 1] != 0; ++i) {
            weights[i] = weights[i - 1] * mean / (1000 * i);
        }
    }

    function _total(uint256[SCORES] memory first, uint256[SCORES] memory second) private pure returns (uint256 total) {
        for (uint256 a; a < SCORES && first[a] != 0; ++a) {
            for (uint256 b; a + b < SCORES && second[b] != 0; ++b) total += first[a] * second[b];
        }
    }
}
