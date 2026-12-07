// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {HalfTimeResults} from "./HalfTimeResults.sol";
import {PeriodPrices} from "./PeriodPrices.sol";
import {PeriodSportsbook} from "./PeriodSportsbook.sol";
import {SportsHub} from "./SportsHub.sol";

contract AutoCashoutSportsbook is PeriodSportsbook {
    using SafeERC20 for IERC20;

    struct Rule {
        uint256 threshold;
        uint64 revision;
        uint16 retired;
        bool atOrBelow;
    }

    mapping(uint256 => Rule) private rules;

    error InvalidCashoutThreshold();
    error AutoCashoutNotReady();

    event AutoCashoutConfigured(uint256 indexed id, uint64 revision, uint256 threshold, bool atOrBelow);
    event AutoCashoutExecuted(uint256 indexed id, uint64 revision, uint256 amount);

    constructor(SportsHub registry, IERC20 currency, address pricePublisher, address reserveTreasury,
        HalfTimeResults results, PeriodPrices model)
        PeriodSportsbook(registry, currency, pricePublisher, reserveTreasury, results, model)
    {}

    function setAutoCashout(uint256 id, uint256 threshold, bool atOrBelow) external {
        Bet storage ticket = bets[id];
        if (ticket.bettor != msg.sender) revert Unauthorized();
        if (threshold != 0) {
            if (ticket.grade != Grade.Pending || !_supportsCashout(id)) revert CashoutUnavailable();
            if (threshold < MIN_CASHOUT || threshold > _remainingValue(id, ticket.potentialReturn)) revert InvalidCashoutThreshold();
        }
        uint64 revision = rules[id].revision + 1;
        rules[id] = Rule(threshold, revision, cashouts[id].retired, atOrBelow);
        emit AutoCashoutConfigured(id, revision, threshold, atOrBelow);
    }

    function autoCashoutRule(uint256 id) public view returns (Rule memory rule) {
        rule = rules[id];
        if (rule.retired != cashouts[id].retired || bets[id].grade != Grade.Pending) rule.threshold = 0;
    }

    function autoCashoutQuote(uint256 id) public view returns (uint256 amount, uint64 revision) {
        Rule memory rule = autoCashoutRule(id);
        revision = rule.revision;
        if (rule.threshold == 0) return (0, revision);
        (amount,) = cashoutQuote(id, BPS);
        if (rule.atOrBelow ? amount > rule.threshold : amount < rule.threshold) amount = 0;
    }

    function executeAutoCashout(uint256 id, uint64 expectedRevision) external nonReentrant {
        (uint256 amount, uint64 revision) = autoCashoutQuote(id);
        if (amount == 0 || revision != expectedRevision) revert AutoCashoutNotReady();
        _applyCashout(id, amount, BPS - cashouts[id].retired);
        token.safeTransfer(bets[id].bettor, amount);
        emit AutoCashoutExecuted(id, revision, amount);
    }
}
