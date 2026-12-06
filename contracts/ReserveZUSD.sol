// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ZUSD} from "./ZUSD.sol";

contract ReserveZUSD is ZUSD {
    using SafeERC20 for IERC20;

    uint256 public constant INITIAL_RESERVE = 2_000_000_000e6;
    IERC20 public immutable legacyToken;

    error InvalidMigration();
    event LegacyConverted(address indexed wallet, uint256 amount);

    constructor(IERC20Metadata legacy, address treasury) {
        if (treasury == address(0)) revert InvalidMigration();
        if (address(legacy) != address(0) && (address(legacy).code.length == 0 || legacy.decimals() != 6)) revert InvalidMigration();
        legacyToken = legacy;
        _mint(treasury, INITIAL_RESERVE);
    }

    function convertLegacy(uint256 amount) external {
        if (amount == 0 || address(legacyToken) == address(0)) revert InvalidMigration();
        legacyToken.safeTransferFrom(msg.sender, address(this), amount);
        _mint(msg.sender, amount);
        emit LegacyConverted(msg.sender, amount);
    }
}
