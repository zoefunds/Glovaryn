// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ReserveZUSD} from "../contracts/ReserveZUSD.sol";
import {ZUSD} from "../contracts/ZUSD.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";

interface ReserveVm {
    function prank(address) external;
    function expectRevert(bytes4) external;
    function expectRevert(bytes calldata) external;
}

contract ReserveZUSDTest {
    ReserveVm private constant vm = ReserveVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant PLAYER = address(0x100);

    function testFreshDeploymentStartsWithoutPriorWalletBalancesOrConversion() public {
        ReserveZUSD fresh = new ReserveZUSD(IERC20Metadata(address(0)), address(this));
        require(fresh.balanceOf(PLAYER) == 0 && fresh.nextClaimAt(PLAYER) == 0);
        require(fresh.totalSupply() == 2_000_000_000e6);
        vm.expectRevert(ReserveZUSD.InvalidMigration.selector);
        vm.prank(PLAYER);
        fresh.convertLegacy(1e6);
        vm.prank(PLAYER);
        fresh.claim();
        require(fresh.balanceOf(PLAYER) == 1_000e6);
    }

    function testGenesisReserveAndOneWayLegacyConversion() public {
        ZUSD old = new ZUSD();
        ReserveZUSD fresh = new ReserveZUSD(old, address(this));
        require(fresh.totalSupply() == 2_000_000_000e6);
        require(fresh.balanceOf(address(this)) == 2_000_000_000e6);
        require(fresh.balanceOf(PLAYER) == 0);
        vm.prank(PLAYER);
        old.claim();
        vm.prank(PLAYER);
        old.approve(address(fresh), 125e6);
        vm.prank(PLAYER);
        fresh.convertLegacy(125e6);
        require(old.balanceOf(PLAYER) == 875e6 && old.balanceOf(address(fresh)) == 125e6);
        require(fresh.balanceOf(PLAYER) == 125e6);
        require(fresh.totalSupply() == 2_000_000_125e6);
        vm.expectRevert(ReserveZUSD.InvalidMigration.selector);
        fresh.convertLegacy(0);

        vm.prank(PLAYER);
        fresh.claim();
        require(fresh.balanceOf(PLAYER) == 1125e6);
        vm.expectRevert(abi.encodeWithSelector(ZUSD.FaucetCoolingDown.selector, fresh.nextClaimAt(PLAYER)));
        vm.prank(PLAYER);
        fresh.claim();
    }
}
