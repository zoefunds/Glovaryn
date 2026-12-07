// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {AutoCashoutRules} from "./AutoCashoutRules.sol";
import {HalfTimeResults} from "./HalfTimeResults.sol";
import {PeriodPrices} from "./PeriodPrices.sol";
import {PeriodSportsbook} from "./PeriodSportsbook.sol";
import {SportsHub} from "./SportsHub.sol";

contract AutoCashoutSportsbook is PeriodSportsbook {
    using SafeERC20 for IERC20;

    AutoCashoutRules public immutable cashoutRules;

    error InvalidCashoutThreshold();
    error AutoCashoutNotReady();

    event AutoCashoutConfigured(uint256 indexed id, uint64 revision, uint256 threshold, bool atOrBelow);
    event AutoCashoutExecuted(uint256 indexed id, uint64 revision, uint256 amount);

    constructor(SportsHub registry, IERC20 currency, address pricePublisher, address reserveTreasury,
        HalfTimeResults results, PeriodPrices model)
        PeriodSportsbook(registry, currency, pricePublisher, reserveTreasury, results, model)
    {
        cashoutRules = new AutoCashoutRules();
    }

    function setAutoCashout(uint256 id, uint256 threshold, bool atOrBelow) external nonReentrant {
        Bet storage ticket = bets[id];
        if (ticket.bettor != msg.sender) revert Unauthorized();
        if (threshold != 0) {
            if (ticket.grade != Grade.Pending || !_supportsCashout(id)) revert CashoutUnavailable();
            if (threshold < MIN_CASHOUT || threshold > _remainingValue(id, ticket.potentialReturn)) revert InvalidCashoutThreshold();
        }
        uint64 revision = cashoutRules.configure(id, threshold, atOrBelow);
        emit AutoCashoutConfigured(id, revision, threshold, atOrBelow);
        uint256 amount = _targetedQuote(id, threshold, atOrBelow);
        if (amount != 0) _executeAutoCashout(id, amount, revision);
    }

    function autoCashoutQuote(uint256 id) public view returns (uint256 amount, uint64 revision) {
        (uint256 threshold, uint64 currentRevision, bool atOrBelow) = cashoutRules.rules(id);
        return (_targetedQuote(id, threshold, atOrBelow), currentRevision);
    }

    function _targetedQuote(uint256 id, uint256 threshold, bool atOrBelow) private view returns (uint256 amount) {
        if (threshold == 0) return 0;
        (amount,) = cashoutQuote(id, BPS);
        if (atOrBelow ? amount > threshold : amount < threshold) amount = 0;
    }

    function executeAutoCashout(uint256 id, uint64 expectedRevision) external nonReentrant {
        (uint256 amount, uint64 revision) = autoCashoutQuote(id);
        if (amount == 0 || revision != expectedRevision) revert AutoCashoutNotReady();
        _executeAutoCashout(id, amount, revision);
    }

    function _executeAutoCashout(uint256 id, uint256 amount, uint64 revision) private {
        _applyCashout(id, amount, BPS - cashouts[id].retired);
        token.safeTransfer(bets[id].bettor, amount);
        emit AutoCashoutExecuted(id, revision, amount);
    }

    function _clearCashoutRule(uint256 id) internal override {
        cashoutRules.clear(id);
    }
}
