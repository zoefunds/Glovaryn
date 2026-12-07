// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {FootballRegistry} from "../contracts/FootballRegistry.sol";
import {HalfTimeResults} from "../contracts/HalfTimeResults.sol";
import {PeriodPrices} from "../contracts/PeriodPrices.sol";
import {PeriodSportsbook} from "../contracts/PeriodSportsbook.sol";
import {ReserveZUSD} from "../contracts/ReserveZUSD.sol";
import {Sportsbook} from "../contracts/Sportsbook.sol";
import {SportsHub} from "../contracts/SportsHub.sol";

interface RegistryVm {
    function warp(uint256) external;
    function prank(address) external;
    function startPrank(address) external;
    function stopPrank() external;
    function expectRevert(bytes4) external;
    function expectRevert(bytes calldata) external;
}

contract FootballRegistryTest {
    RegistryVm private constant vm = RegistryVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant REGISTRAR = address(0x100);
    address private constant SIGNER = address(0x200);
    address private constant BETTOR = address(0x300);
    uint64 private constant KICKOFF = 1_800_010_800;
    uint8 private constant LEAGUE = 39;
    uint64 private constant EVENT = 101;
    bytes32 private constant REGULATION_TX = keccak256("regulation-verdict");
    bytes32 private constant HALF_TX = keccak256("half-time-verdict");

    FootballRegistry private registry;

    function setUp() public {
        vm.warp(KICKOFF - 2 hours);
        registry = new FootballRegistry(SIGNER, REGISTRAR);
    }

    function testAuthorizedRegistrationBindsEventIdentityAndRejectsDuplicates() public {
        vm.expectRevert(FootballRegistry.Unauthorized.selector);
        registry.registerFixture(LEAGUE, EVENT, KICKOFF, 42, 77, "Home", "Away");
        uint256 id = _register(EVENT);
        bytes32 identity = keccak256(abi.encode(block.chainid, address(registry), id, LEAGUE, EVENT, KICKOFF, uint32(42), uint32(77)));
        require(registry.fixtureHash(id) == identity);
        require(registry.existingFixture(keccak256(abi.encode(LEAGUE, EVENT))) == id);

        vm.expectRevert(abi.encodeWithSelector(FootballRegistry.AlreadyExists.selector, id));
        _register(EVENT);
        vm.expectRevert(FootballRegistry.InvalidFixture.selector);
        vm.prank(REGISTRAR);
        registry.registerFixture(40, EVENT, KICKOFF, 42, 77, "Home", "Away");
        vm.expectRevert(FootballRegistry.InvalidRules.selector);
        vm.prank(REGISTRAR);
        registry.registerFixture(LEAGUE, EVENT + 1, uint64(block.timestamp + 14 minutes), 42, 77, "Home", "Away");
    }

    function testDecisionRequiresAuthorizedSignerCorrectIdentityAndUniqueHash() public {
        uint256 first = _register(EVENT);
        uint256 next = _register(EVENT + 1);
        uint256 expired = _register(EVENT + 2);
        bytes32 firstRules = registry.fixtureHash(first);
        bytes32 nextRules = registry.fixtureHash(next);
        vm.expectRevert(FootballRegistry.Unauthorized.selector);
        vm.prank(REGISTRAR);
        registry.certifyFixture(first, firstRules, FootballRegistry.Result.Complete, 2, 1, REGULATION_TX);
        vm.expectRevert(FootballRegistry.WrongSettlementWindow.selector);
        _complete(first, firstRules);

        vm.warp(KICKOFF + 90 minutes);
        vm.expectRevert(FootballRegistry.InvalidDecision.selector);
        _complete(next, firstRules);
        _complete(first, firstRules);
        require(registry.usedResolution(REGULATION_TX));
        require(registry.fixture(first).resolutionTx == REGULATION_TX);
        vm.expectRevert(FootballRegistry.FixtureDecided.selector);
        _complete(first, firstRules);
        vm.expectRevert(FootballRegistry.InvalidDecision.selector);
        _complete(next, nextRules);
        vm.expectRevert(FootballRegistry.InvalidDecision.selector);
        vm.prank(SIGNER);
        registry.certifyFixture(next, nextRules, FootballRegistry.Result.Void, 1, 0, HALF_TX);
        vm.prank(SIGNER);
        registry.certifyFixture(next, nextRules, FootballRegistry.Result.Void, 0, 0, HALF_TX);
        require(registry.fixture(next).result == FootballRegistry.Result.Void);

        vm.warp(KICKOFF + 7 days);
        bytes32 expiredRules = registry.fixtureHash(expired);
        vm.expectRevert(FootballRegistry.WrongSettlementWindow.selector);
        _complete(expired, expiredRules);
    }

    function testExistingSportsbookAndPeriodResultsReadTheFootballRegistry() public {
        uint64 fixture = uint64(_register(EVENT));
        SportsHub registryAbi = SportsHub(address(registry));
        ReserveZUSD token = new ReserveZUSD(IERC20Metadata(address(0)), address(this));
        HalfTimeResults halves = new HalfTimeResults(registryAbi);
        PeriodSportsbook book = new PeriodSportsbook(registryAbi, token, REGISTRAR, address(this), halves, new PeriodPrices());
        Sportsbook.Offer[] memory offers = new Sportsbook.Offer[](2);
        offers[0] = Sportsbook.Offer(1500, 3e6);
        offers[1] = Sportsbook.Offer(1502, 4e6);
        vm.prank(REGISTRAR);
        book.publishModeledPrices(fixture, offers, Sportsbook.Goals(1400, 1100));
        token.approve(address(book), 100e6);
        book.depositReserve(100e6);

        vm.startPrank(BETTOR);
        token.claim();
        token.approve(address(book), 20e6);
        Sportsbook.Leg[] memory picks = new Sportsbook.Leg[](1);
        picks[0] = Sportsbook.Leg(fixture, 1502, 4e6);
        book.placeSingles(picks, 10e6, false);
        picks[0] = Sportsbook.Leg(fixture, 1500, 3e6);
        book.placeSingles(picks, 10e6, false);
        vm.stopPrank();

        vm.warp(KICKOFF + 90 minutes);
        bytes32 rules = registry.fixtureHash(fixture);
        _complete(fixture, rules);
        (Sportsbook.Grade pending,) = book.currentGrade(1);
        require(pending == Sportsbook.Grade.Pending);
        vm.prank(SIGNER);
        halves.certify(fixture, rules, 2, 0, 2, 1, HALF_TX);
        book.settle(1);
        book.settle(2);
        (, Sportsbook.Grade lost,,, uint256 payout) = book.bets(2);
        require(lost == Sportsbook.Grade.Lost && payout == 0);
        require(token.balanceOf(BETTOR) == 1020e6 && book.freeReserve() == 80e6 && book.reserved() == 0);
    }

    function testRegistryExposesNoPoolEntryPoints() public {
        uint256 id = _register(EVENT);
        uint16[] memory legs = new uint16[](1);
        legs[0] = 100;
        (bool listed,) = address(registry).staticcall(abi.encodeWithSignature("marketCount()"));
        (bool created,) = address(registry).call(abi.encodeWithSignature("createOffer(uint256,uint16[])", id, legs));
        (bool staked,) = address(registry).call(abi.encodeWithSignature("stake(uint256,bool,uint256)", id, true, 1e6));
        require(!listed && !created && !staked);
    }

    function _register(uint64 eventId) private returns (uint256) {
        vm.prank(REGISTRAR);
        return registry.registerFixture(LEAGUE, eventId, KICKOFF, 42, 77, "Home", "Away");
    }

    function _complete(uint256 id, bytes32 rules) private {
        vm.prank(SIGNER);
        registry.certifyFixture(id, rules, FootballRegistry.Result.Complete, 2, 1, REGULATION_TX);
    }
}
