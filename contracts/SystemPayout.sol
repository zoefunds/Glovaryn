// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface ISystemBook {
    enum Grade { Pending, Won, Lost, Void, CashedOut }

    struct Leg {
        uint64 fixtureId;
        uint16 selection;
        uint32 price;
    }

    function ticketLegs(uint256 id) external view returns (Leg[] memory);
    function gradeLeg(Leg calldata leg) external view returns (Grade);
}

contract SystemPayout {
    uint256 private constant ONE = 1e6;
    uint256 private constant MAX_PRICE = 100e6;
    uint256 private constant MAX_LEGS = 15;

    struct Return {
        uint256 remainder;
        uint256 payout;
    }

    error InvalidSlip();

    function calculate(uint32[] calldata prices, uint8 size, uint16 bankers, uint128 stake) external pure returns (uint256) {
        return _calculate(prices, size, bankers, stake);
    }

    function grade(uint256 id, uint8 size, uint16 bankers, uint128 stake) external view returns (ISystemBook.Grade, uint256) {
        ISystemBook book = ISystemBook(msg.sender);
        ISystemBook.Leg[] memory legs = book.ticketLegs(id);
        uint32[] memory prices = new uint32[](legs.length);
        uint256 viable = legs.length;
        bool pending;
        bool won;
        for (uint256 i; i < legs.length; ++i) {
            ISystemBook.Grade result = book.gradeLeg(legs[i]);
            if (result == ISystemBook.Grade.Lost) {
                if ((bankers & (1 << i)) != 0) return (ISystemBook.Grade.Lost, 0);
                --viable;
            } else if (result == ISystemBook.Grade.Pending) pending = true;
            else if (result == ISystemBook.Grade.Void) prices[i] = uint32(ONE);
            else {
                won = true;
                prices[i] = legs[i].price;
            }
        }
        if (viable < size) return (ISystemBook.Grade.Lost, 0);
        if (pending) return (ISystemBook.Grade.Pending, 0);
        return (won ? ISystemBook.Grade.Won : ISystemBook.Grade.Void, _calculate(prices, size, bankers, stake));
    }

    function _calculate(uint32[] memory prices, uint8 size, uint16 bankers, uint128 stake) private pure returns (uint256) {
        uint256 length = prices.length;
        if (size < 2 || size >= length || length > MAX_LEGS || bankers >> length != 0) revert InvalidSlip();

        uint256 bankerCount;
        for (uint256 i; i < length; ++i) {
            if (prices[i] > MAX_PRICE) revert InvalidSlip();
            if ((bankers & (1 << i)) != 0) ++bankerCount;
        }
        if (bankerCount >= size) revert InvalidSlip();
        uint256 remaining = size - bankerCount;
        uint32[] memory choices = new uint32[](length - bankerCount);
        uint256 count = 1;
        for (uint256 i; i < remaining; ++i) count = count * (choices.length - i) / (i + 1);

        uint256 low = stake / count;
        uint256 high = low + 1;
        uint256 choice;
        // Round after each multiplier. Apply bankers in fixture order before the other legs.
        for (uint256 i; i < length; ++i) {
            uint32 price = prices[i];
            if ((bankers & (1 << i)) != 0) {
                low = low * price / ONE;
                high = high * price / ONE;
            } else {
                choices[choice++] = price;
            }
        }
        Return memory result = Return(stake % count, 0);
        _sum(choices, 0, remaining, low, high, result);
        return result.payout;
    }

    function _sum(uint32[] memory prices, uint256 start, uint256 remaining, uint256 low, uint256 high, Return memory result) private pure {
        // uint128 stake, at most 15 multipliers of 100 and at most 6,435 lines fit in uint256.
        unchecked {
            if (remaining == 0) {
                if (result.remainder == 0) result.payout += low;
                else {
                    --result.remainder;
                    result.payout += high;
                }
                return;
            }
            uint256 end = prices.length - remaining;
            for (uint256 i = start; i <= end; ++i) {
                uint32 price = prices[i];
                _sum(prices, i + 1, remaining - 1, low * price / ONE, high * price / ONE, result);
            }
        }
    }
}
