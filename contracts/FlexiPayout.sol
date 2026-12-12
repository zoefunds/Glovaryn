// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ISystemBook} from "./SystemPayout.sol";

interface IFlexiBook is ISystemBook {
    function activePrice(uint64 fixtureId, uint16 selection) external view returns (uint32);
}

contract FlexiPayout {
    uint256 private constant ONE = 1e6;
    uint256 private constant SCALE = 1e36;
    uint256 private constant CASHOUT_SCALE = 1e27;
    uint256 private constant MAX_LEGS = 15;

    struct Outcomes {
        uint32[] accepted;
        uint32[] openPrices;
        uint8 active;
        uint8 open;
        uint8 wins;
        uint8 voids;
        bool unavailable;
    }

    error InvalidSlip();

    function quote(uint32[] calldata prices, uint8 required, uint128 stake) external pure returns (uint256) {
        if (prices.length < 3 || prices.length > MAX_LEGS || required == 0 || required >= prices.length) {
            revert InvalidSlip();
        }
        for (uint256 i; i < prices.length; ++i) {
            if (prices[i] < 1_010_000 || prices[i] > 100e6) revert InvalidSlip();
        }
        return _returnFor(prices, prices.length, required, stake);
    }

    function grade(uint256 id, uint8 required, uint128 stake, uint256 locked) external view returns (ISystemBook.Grade, uint256) {
        Outcomes memory outcomes = _outcomes(id, false);
        if (outcomes.wins >= required) return (ISystemBook.Grade.Won, locked);
        if (outcomes.wins + outcomes.open + outcomes.voids < required) return (ISystemBook.Grade.Lost, 0);
        if (outcomes.open != 0) return (ISystemBook.Grade.Pending, 0);
        return (outcomes.wins == 0 ? ISystemBook.Grade.Void : ISystemBook.Grade.Won, _reduced(outcomes, required, stake, locked));
    }

    function cashoutValue(uint256 id, uint8 required, uint128 stake, uint256 locked) external view returns (uint256) {
        Outcomes memory outcomes = _outcomes(id, true);
        if (outcomes.unavailable || outcomes.open == 0 || outcomes.wins >= required ||
            outcomes.wins + outcomes.open + outcomes.voids < required) return 0;

        uint256 moreWins = required - outcomes.wins;
        uint256 fullProbability = _chance(outcomes.openPrices, outcomes.open, moreWins);
        uint256 value = Math.mulDiv(locked, fullProbability, SCALE);
        if (outcomes.voids == 0) return value;

        uint256 withVoids = _chance(outcomes.openPrices, outcomes.open, moreWins > outcomes.voids ? moreWins - outcomes.voids : 0);
        uint256 reduced = _reduced(outcomes, required, stake, locked);
        return value + Math.mulDiv(reduced, withVoids - fullProbability, SCALE);
    }

    function multipleCashout(uint256 id, uint256 stake) external view returns (uint256 potential, uint256 probability) {
        IFlexiBook book = IFlexiBook(msg.sender);
        ISystemBook.Leg[] memory legs = book.ticketLegs(id);
        potential = stake;
        probability = CASHOUT_SCALE;
        bool pending;
        for (uint256 i; i < legs.length; ++i) {
            ISystemBook.Leg memory leg = legs[i];
            ISystemBook.Grade result = book.gradeLeg(leg);
            if (result == ISystemBook.Grade.Void) continue;
            if (result == ISystemBook.Grade.Lost) return (0, 0);
            if (result == ISystemBook.Grade.Pending) {
                uint32 current = book.activePrice(leg.fixtureId, leg.selection);
                if (current == 0) return (0, 0);
                pending = true;
                probability = probability * ONE / current;
            }
            potential = Math.mulDiv(potential, leg.price, ONE);
        }
        if (!pending) return (0, 0);
    }

    function _outcomes(uint256 id, bool includeOpenPrices) private view returns (Outcomes memory outcomes) {
        IFlexiBook book = IFlexiBook(msg.sender);
        ISystemBook.Leg[] memory legs = book.ticketLegs(id);
        outcomes.accepted = new uint32[](legs.length);
        outcomes.openPrices = new uint32[](includeOpenPrices ? legs.length : 0);
        for (uint256 i; i < legs.length; ++i) {
            ISystemBook.Leg memory leg = legs[i];
            ISystemBook.Grade result = book.gradeLeg(leg);
            if (result == ISystemBook.Grade.Void) {
                ++outcomes.voids;
                continue;
            }
            outcomes.accepted[outcomes.active++] = leg.price;
            if (result == ISystemBook.Grade.Won) ++outcomes.wins;
            if (result == ISystemBook.Grade.Pending) {
                if (includeOpenPrices) {
                    uint32 current = book.activePrice(leg.fixtureId, leg.selection);
                    if (current == 0) {
                        outcomes.unavailable = true;
                        return outcomes;
                    }
                    outcomes.openPrices[outcomes.open] = current;
                }
                ++outcomes.open;
            }
        }
    }

    function _reduced(Outcomes memory outcomes, uint8 required, uint128 stake, uint256 locked) private pure returns (uint256) {
        if (outcomes.voids >= required) return stake;
        return Math.min(locked, _returnFor(outcomes.accepted, outcomes.active, required - outcomes.voids, stake));
    }

    function _returnFor(uint32[] memory prices, uint256 length, uint256 required, uint128 stake) private pure returns (uint256) {
        return Math.mulDiv(stake, SCALE, _chance(prices, length, required));
    }

    function _chance(uint32[] memory prices, uint256 length, uint256 required) private pure returns (uint256) {
        if (required == 0) return SCALE;
        if (required > length) return 0;
        uint256[] memory chances = new uint256[](required + 1);
        chances[0] = SCALE;
        for (uint256 i; i < length; ++i) {
            uint256 odds = prices[i];
            uint256 last = Math.min(i + 1, required);
            for (uint256 count = last; count > 0; --count) {
                uint256 existing = chances[count];
                uint256 added = chances[count - 1] * ONE / odds;
                // The last bucket represents this many wins or more, so it cannot lose probability.
                chances[count] = count == required ? existing + added : existing - existing * ONE / odds + added;
            }
            chances[0] -= chances[0] * ONE / odds;
        }
        return chances[required];
    }
}
