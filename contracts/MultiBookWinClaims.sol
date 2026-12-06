// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Sportsbook} from "./Sportsbook.sol";
import {WinClaims} from "./WinClaims.sol";

contract MultiBookWinClaims is WinClaims {
    struct BookWins {
        Sportsbook sportsbook;
        uint256[] ids;
    }

    function claimAcrossBooks(BookWins[] calldata books) external returns (uint256 claimed) {
        for (uint256 i; i < books.length; ++i) {
            claimed += _claimBook(books[i].sportsbook, books[i].ids);
        }
        if (claimed == 0) revert NoClaimableWins();
    }
}
