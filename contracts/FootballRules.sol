// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

library FootballRules {
    error InvalidSelection();

    function validate(uint16[] calldata legs) internal pure {
        if (legs.length == 0 || legs.length > 3) revert InvalidSelection();
        uint16 previousFamily;
        for (uint256 i; i < legs.length; ++i) {
            uint16 leg = legs[i];
            uint16 family = leg / 100;
            uint16 selection = leg % 100;
            if (family <= previousFamily || !_valid(family, selection)) revert InvalidSelection();
            if (family == 4 && legs.length > 1) revert InvalidSelection();
            previousFamily = family;
        }
        if (legs.length == 1) return;

        // Every threshold is at most five. This score grid includes a witness
        // for each satisfiable combination in the supported rule set.
        for (uint8 home; home <= 6; ++home) {
            for (uint8 away; away <= 6; ++away) {
                if (wins(legs, home, away)) return;
            }
        }
        revert InvalidSelection();
    }

    function wins(uint16[] memory legs, uint8 home, uint8 away) internal pure returns (bool) {
        for (uint256 i; i < legs.length; ++i) {
            if (!_winsLeg(legs[i], home, away)) return false;
        }
        return true;
    }

    function validSingle(uint16 leg) internal pure returns (bool) {
        return _valid(leg / 100, leg % 100);
    }

    function selectionMarket(uint16 leg) internal pure returns (uint16) {
        uint16 family = leg / 100;
        if (family == 2 || family == 6 || family == 7) return family * 100 + leg % 10;
        return family * 100;
    }

    function winsSingle(uint16 leg, uint8 home, uint8 away) internal pure returns (bool) {
        return _winsLeg(leg, home, away);
    }

    function stillOpen(uint16 leg, uint8 home, uint8 away) internal pure returns (bool) {
        uint16 family = leg / 100;
        uint16 selection = leg % 100;
        if (family == 2) return uint16(home) + away < selection % 10;
        if (family == 3) return home == 0 || away == 0;
        if (family == 4) return home <= selection / 10 && away <= selection % 10;
        if (family == 6) return home < selection % 10;
        if (family == 7) return away < selection % 10;
        return true;
    }

    function _valid(uint16 family, uint16 selection) private pure returns (bool) {
        if (family == 1 || family == 5) return selection <= 2;
        if (family == 3) return selection <= 1;
        if (family == 4) return selection / 10 <= 6 && selection % 10 <= 6;
        if (family == 2 || family == 6 || family == 7) {
            return (selection >= 1 && selection <= 5) || (selection >= 11 && selection <= 15);
        }
        return false;
    }

    function _winsLeg(uint16 leg, uint8 home, uint8 away) private pure returns (bool) {
        uint16 family = leg / 100;
        uint16 selection = leg % 100;
        uint8 result = home > away ? 0 : home == away ? 1 : 2;
        if (family == 1) return result == selection;
        if (family == 3) return (home > 0 && away > 0) == (selection == 0);
        if (family == 4) return home == selection / 10 && away == selection % 10;
        if (family == 5) return result != selection;
        uint16 goals = family == 2 ? uint16(home) + away : family == 6 ? home : away;
        return selection < 10 ? goals >= selection : goals < selection - 10;
    }
}
