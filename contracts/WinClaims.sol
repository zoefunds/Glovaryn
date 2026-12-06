// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Sportsbook} from "./Sportsbook.sol";

contract WinClaims {
    error NoClaimableWins();

    function winningTickets(Sportsbook sportsbook, address bettor, uint256 offset, uint256 limit)
        external view returns (uint256 total, uint256[] memory wins, uint256 count)
    {
        uint256[] memory ids;
        Sportsbook.Bet[] memory entries;
        (total, ids, entries) = sportsbook.myBets(bettor, offset, limit);
        wins = new uint256[](ids.length);
        for (uint256 i; i < ids.length; ++i) {
            if (entries[i].grade == Sportsbook.Grade.Pending && _hasWin(sportsbook, ids[i])) {
                wins[count++] = ids[i];
            }
        }
    }

    function claimWins(Sportsbook sportsbook, uint256[] calldata ids) external returns (uint256 claimed) {
        claimed = _claimBook(sportsbook, ids);
        if (claimed == 0) revert NoClaimableWins();
    }

    function _claimBook(Sportsbook sportsbook, uint256[] calldata ids) internal returns (uint256 claimed) {
        for (uint256 i; i < ids.length; ++i) {
            uint256 id = ids[i];
            (address bettor, Sportsbook.Grade stored,,,) = sportsbook.bets(id);
            if (bettor == msg.sender && stored == Sportsbook.Grade.Pending && _hasWin(sportsbook, id)) {
                sportsbook.settle(id);
                ++claimed;
            }
        }
    }

    function _hasWin(Sportsbook sportsbook, uint256 id) private view returns (bool) {
        (Sportsbook.Grade grade, uint256 payout) = sportsbook.currentGrade(id);
        return grade == Sportsbook.Grade.Won && payout != 0;
    }
}
