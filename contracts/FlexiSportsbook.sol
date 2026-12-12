// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {FlexiPayout} from "./FlexiPayout.sol";
import {HalfTimeResults} from "./HalfTimeResults.sol";
import {PeriodPrices} from "./PeriodPrices.sol";
import {PeriodSportsbook} from "./PeriodSportsbook.sol";
import {SportsHub} from "./SportsHub.sol";
import {ISystemBook} from "./SystemPayout.sol";

contract FlexiSportsbook is PeriodSportsbook {
    FlexiPayout public immutable flexiPayout;
    mapping(uint256 => uint8) public flexiRequired;

    event FlexiPlaced(uint256 indexed id, uint8 required);
    error FlexiQuoteChanged(uint256 payout);

    constructor(SportsHub registry, IERC20 currency, address pricePublisher, address reserveTreasury,
        HalfTimeResults results, PeriodPrices model)
        PeriodSportsbook(registry, currency, pricePublisher, reserveTreasury, results, model)
    {
        flexiPayout = new FlexiPayout();
    }

    function placeFlexi(Leg[] calldata legs, uint8 required, uint128 stake, uint256 expectedReturn)
        external nonReentrant returns (uint256 id)
    {
        _validateStake(stake);
        if (legs.length > MAX_SYSTEM_LEGS) revert InvalidSlip();
        uint256 payout = flexiPayout.quote(_verifiedPrices(legs), required, stake);
        if (payout != expectedReturn) revert FlexiQuoteChanged(payout);
        id = _placeCombined(legs, stake, payout);
        flexiRequired[id] = required;
        emit FlexiPlaced(id, required);
    }

    function activePrice(uint64 fixtureId, uint16 selection) external view returns (uint32) {
        return _marketOpen(fixtureId, sports.fixture(fixtureId)) ? price[fixtureId][selection] : 0;
    }

    function currentGrade(uint256 id) public view override returns (Grade grade, uint256 payout) {
        uint8 required = flexiRequired[id];
        if (required == 0) return super.currentGrade(id);
        Bet storage ticket = bets[id];
        if (ticket.grade != Grade.Pending) return (ticket.grade, ticket.payout);
        (ISystemBook.Grade result, uint256 amount) = flexiPayout.grade(id, required, ticket.stake, ticket.potentialReturn);
        return (Grade(uint8(result)), _remainingValue(id, amount));
    }

    function _cashoutValue(uint256 id, uint256 stake, Leg[] storage) internal view override returns (uint256, uint256) {
        uint8 required = flexiRequired[id];
        if (required == 0) return flexiPayout.multipleCashout(id, stake);
        return (flexiPayout.cashoutValue(id, required, uint128(stake), bets[id].potentialReturn), 1e27);
    }

    function _supportsEdit(uint256 id) internal view override returns (bool) {
        return flexiRequired[id] == 0;
    }
}
