// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {FootballRules} from "./FootballRules.sol";

library FootballPeriods {
    uint16 internal constant FIRST_HALF = 800;
    uint16 internal constant SECOND_HALF = 1500;
    uint16 private constant PERIOD_WIDTH = 700;

    function period(uint16 selection) internal pure returns (uint8) {
        if (selection < FIRST_HALF) return 0;
        return selection < SECOND_HALF ? 1 : 2;
    }

    function normalize(uint16 selection) internal pure returns (uint16) {
        return selection - uint16(period(selection)) * PERIOD_WIDTH;
    }

    function valid(uint16 selection) internal pure returns (bool) {
        return FootballRules.validSingle(normalize(selection));
    }

    function market(uint16 selection) internal pure returns (uint16) {
        uint16 base = normalize(selection);
        return FootballRules.selectionMarket(base) + selection - base;
    }
}
