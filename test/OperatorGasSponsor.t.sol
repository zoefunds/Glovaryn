// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {OperatorGasSponsor} from "../contracts/OperatorGasSponsor.sol";

interface GasSponsorVm {
    function deal(address, uint256) external;
    function warp(uint256) external;
    function prank(address) external;
    function expectRevert(bytes4) external;
}

contract OperatorGasSponsorTest {
    GasSponsorVm private constant vm = GasSponsorVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address payable private constant ODDS = payable(address(0x100));
    address payable private constant SETTLEMENT = payable(address(0x200));
    address private constant KEEPER = address(0x300);
    OperatorGasSponsor private sponsor;

    function setUp() public {
        OperatorGasSponsor.Operator[] memory settings = new OperatorGasSponsor.Operator[](2);
        settings[0] = OperatorGasSponsor.Operator(ODDS, 0.01 ether, 0.03 ether);
        settings[1] = OperatorGasSponsor.Operator(SETTLEMENT, 0.005 ether, 0.025 ether);
        sponsor = new OperatorGasSponsor(payable(address(this)), settings);
    }

    function testTopsUpEligibleOperatorsWithoutFundingTheCaller() public {
        vm.deal(address(sponsor), 0.05 ether);
        vm.deal(ODDS, 0.005 ether);
        vm.deal(SETTLEMENT, 0);
        (uint256 eligible, uint256 fundable, uint256 amount) = sponsor.status();
        require(eligible == 2 && fundable == 2 && amount == 0.05 ether);
        vm.prank(KEEPER);
        sponsor.topUp();
        require(ODDS.balance == 0.03 ether && SETTLEMENT.balance == 0.025 ether);
        require(KEEPER.balance == 0 && address(sponsor).balance == 0);
    }

    function testCooldownAndPoolBalanceLimitRepeatPayments() public {
        vm.deal(address(sponsor), 0.03 ether);
        vm.deal(SETTLEMENT, 0);
        sponsor.topUp();
        vm.deal(ODDS, 0);
        vm.deal(address(sponsor), 0.05 ether);
        vm.warp(sponsor.nextTopUp(ODDS) - 1);
        sponsor.topUp();
        require(ODDS.balance == 0 && SETTLEMENT.balance == 0.025 ether);
        vm.warp(sponsor.nextTopUp(ODDS));
        (uint256 eligible, uint256 fundable,) = sponsor.status();
        require(eligible == 1 && fundable == 0);
        sponsor.topUp();
        require(ODDS.balance == 0);
        vm.deal(address(sponsor), 0.03 ether);
        sponsor.topUp();
        require(ODDS.balance == 0.03 ether);
    }

    function testOnlyTheTreasuryCanWithdrawThePool() public {
        vm.deal(address(sponsor), 0.03 ether);
        vm.expectRevert(OperatorGasSponsor.Unauthorized.selector);
        vm.prank(KEEPER);
        sponsor.withdraw(0.01 ether);
        sponsor.withdraw(0.01 ether);
        require(address(sponsor).balance == 0.02 ether);
    }

    receive() external payable {}
}
