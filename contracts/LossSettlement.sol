// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Sportsbook} from "./Sportsbook.sol";

contract LossSettlement {
    uint256 public constant MAX_BATCH = 16;

    error InvalidBatch();

    function findLosses(Sportsbook sportsbook, uint256 first, uint256 count) external view returns (uint16 lost) {
        if (first == 0 || count == 0 || count > MAX_BATCH) revert InvalidBatch();
        for (uint256 i; i < count; ++i) {
            uint256 id = first + i;
            if (!_pending(sportsbook, id)) continue;
            // Grading a surviving System can enumerate thousands of combinations.
            // A losing ticket returns after grading its legs, before computing any return.
            try sportsbook.currentGrade{gas: 2_000_000}(id) returns (Sportsbook.Grade grade, uint256) {
                if (grade == Sportsbook.Grade.Lost) lost |= uint16(1 << i);
            } catch {}
        }
    }

    function release(Sportsbook sportsbook, uint256[] calldata ids) external {
        if (ids.length == 0 || ids.length > MAX_BATCH) revert InvalidBatch();
        for (uint256 i; i < ids.length; ++i) {
            uint256 id = ids[i];
            if (!_pending(sportsbook, id)) continue;
            (Sportsbook.Grade grade,) = sportsbook.currentGrade(id);
            if (grade == Sportsbook.Grade.Lost) sportsbook.settle(id);
        }
    }

    function _pending(Sportsbook sportsbook, uint256 id) private view returns (bool) {
        (address bettor, Sportsbook.Grade stored,,,) = sportsbook.bets(id);
        return bettor != address(0) && stored == Sportsbook.Grade.Pending;
    }
}
