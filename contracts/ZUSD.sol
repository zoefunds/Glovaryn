// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

contract ZUSD is ERC20 {
    uint256 public constant CLAIM_AMOUNT = 1_000e6;
    uint256 public constant COOLDOWN = 72 hours;
    mapping(address => uint256) public nextClaimAt;

    error FaucetCoolingDown(uint256 availableAt);
    event FaucetClaimed(address indexed wallet, uint256 amount, uint256 nextClaim);

    constructor() ERC20("Z-Market Test USD", "zUSDC") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function claim() external {
        uint256 available = nextClaimAt[msg.sender];
        if (block.timestamp < available) revert FaucetCoolingDown(available);
        uint256 next = block.timestamp + COOLDOWN;
        nextClaimAt[msg.sender] = next;
        _mint(msg.sender, CLAIM_AMOUNT);
        emit FaucetClaimed(msg.sender, CLAIM_AMOUNT, next);
    }
}
