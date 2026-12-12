// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

contract OperatorGasSponsor is ReentrancyGuard {
    struct Operator {
        address payable wallet;
        uint96 minimum;
        uint96 target;
    }

    uint256 public constant COOLDOWN = 24 hours;
    address payable public immutable treasury;
    Operator[] private operators;
    mapping(address => uint256) public nextTopUp;

    error InvalidConfiguration();
    error Unauthorized();
    error TransferFailed();

    event OperatorToppedUp(address indexed wallet, uint256 amount, uint256 nextTopUpAt);
    event OperatorTopUpFailed(address indexed wallet);

    constructor(address payable owner, Operator[] memory recipients) {
        if (owner == address(0) || recipients.length == 0 || recipients.length > 8) revert InvalidConfiguration();
        treasury = owner;
        for (uint256 i; i < recipients.length; ++i) {
            Operator memory operator = recipients[i];
            if (operator.wallet == address(0) || operator.wallet == address(this) || operator.minimum == 0
                || operator.minimum >= operator.target || operator.target > 0.05 ether) revert InvalidConfiguration();
            for (uint256 j; j < i; ++j) {
                if (recipients[j].wallet == operator.wallet) revert InvalidConfiguration();
            }
            operators.push(operator);
        }
    }

    receive() external payable {}

    function settings() external view returns (Operator[] memory) {
        return operators;
    }

    function status() external view returns (uint256 eligible, uint256 fundable, uint256 amount) {
        uint256 remaining = address(this).balance;
        for (uint256 i; i < operators.length; ++i) {
            uint256 needed = _needed(operators[i]);
            if (needed == 0) continue;
            ++eligible;
            if (needed > remaining) continue;
            remaining -= needed;
            ++fundable;
            amount += needed;
        }
    }

    function topUp() external nonReentrant {
        for (uint256 i; i < operators.length; ++i) {
            Operator storage operator = operators[i];
            uint256 amount = _needed(operator);
            if (amount == 0 || amount > address(this).balance) continue;
            (bool ok,) = operator.wallet.call{value: amount, gas: 30_000}("");
            if (!ok) {
                emit OperatorTopUpFailed(operator.wallet);
                continue;
            }
            uint256 next = block.timestamp + COOLDOWN;
            nextTopUp[operator.wallet] = next;
            emit OperatorToppedUp(operator.wallet, amount, next);
        }
    }

    function withdraw(uint256 amount) external nonReentrant {
        if (msg.sender != treasury) revert Unauthorized();
        (bool ok,) = treasury.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    function _needed(Operator storage operator) private view returns (uint256) {
        uint256 balance = operator.wallet.balance;
        if (balance >= operator.minimum || block.timestamp < nextTopUp[operator.wallet]) return 0;
        return operator.target - balance;
    }
}
