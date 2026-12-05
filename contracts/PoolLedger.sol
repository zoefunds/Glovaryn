// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

abstract contract PoolLedger is ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Outcome { Pending, Yes, No, Refund }

    struct Market {
        uint64 start;
        uint64 closes;
        Outcome outcome;
        address creator;
        uint256 yes;
        uint256 no;
        uint256 participants;
        uint256 paid;
        uint256 winningRedeemed;
        bytes32 resolutionTx;
    }

    struct Position {
        uint256 yes;
        uint256 no;
        uint256 redeemed;
        bool claimed;
    }

    uint256 public constant GRACE = 7 days;
    uint256 public constant MIN_STAKE = 1e6;
    IERC20 public immutable token;
    address public immutable settlementSigner;
    uint256 public marketCount;
    mapping(uint256 => Market) private markets;
    mapping(uint256 => mapping(address => Position)) public positions;
    mapping(bytes32 => bool) public usedResolution;
    mapping(address => uint256[]) private walletMarkets;

    error InvalidRules();
    error UnknownMarket();
    error AlreadyExists(uint256 id);
    error MarketClosed();
    error WrongSettlementWindow();
    error InvalidDecision();
    error Unauthorized();
    error MarketSettled();
    error StakeTooSmall();
    error NothingToRedeem();

    event MarketCreated(uint256 indexed id, uint64 start, uint64 closes, address indexed creator);
    event Staked(uint256 indexed id, address indexed wallet, bool yes, uint256 amount, uint256 yesPool, uint256 noPool);
    event Settled(uint256 indexed id, Outcome outcome, bytes32 indexed resolutionTx);
    event Redeemed(uint256 indexed id, address indexed wallet, uint256 amount);

    constructor(IERC20 currency, address signer) {
        if (address(currency).code.length == 0 || signer == address(0)) revert InvalidRules();
        token = currency;
        settlementSigner = signer;
    }

    function market(uint256 id) external view returns (Market memory) {
        return _market(id);
    }

    function positionCount(address wallet) external view returns (uint256) {
        return walletMarkets[wallet].length;
    }

    function positionMarket(address wallet, uint256 index) external view returns (uint256) {
        return walletMarkets[wallet][index];
    }

    function stake(uint256 id, bool yes, uint256 amount) external nonReentrant {
        Market storage m = _market(id);
        if (block.timestamp >= m.closes) revert MarketClosed();
        if (amount < MIN_STAKE) revert StakeTooSmall();
        Position storage p = positions[id][msg.sender];
        if (p.yes == 0 && p.no == 0) {
            ++m.participants;
            walletMarkets[msg.sender].push(id);
        }
        if (yes) {
            p.yes += amount;
            m.yes += amount;
        } else {
            p.no += amount;
            m.no += amount;
        }
        token.safeTransferFrom(msg.sender, address(this), amount);
        emit Staked(id, msg.sender, yes, amount, m.yes, m.no);
    }

    function claimable(uint256 id, address wallet) public view returns (uint256) {
        Market storage m = _market(id);
        Position storage p = positions[id][wallet];
        if (p.claimed || m.outcome == Outcome.Pending) return 0;
        if (m.outcome == Outcome.Refund) return p.yes + p.no;
        uint256 won = m.outcome == Outcome.Yes ? p.yes : p.no;
        if (won == 0) return 0;
        uint256 pool = m.outcome == Outcome.Yes ? m.yes : m.no;
        uint256 total = m.yes + m.no;
        if (m.winningRedeemed + won == pool) return total - m.paid;
        return Math.mulDiv(won, total, pool);
    }

    function redeem(uint256 id) external nonReentrant {
        uint256 amount = claimable(id, msg.sender);
        if (amount == 0) revert NothingToRedeem();
        Market storage m = markets[id];
        Position storage p = positions[id][msg.sender];
        p.claimed = true;
        p.redeemed = amount;
        m.paid += amount;
        if (m.outcome == Outcome.Yes) m.winningRedeemed += p.yes;
        if (m.outcome == Outcome.No) m.winningRedeemed += p.no;
        token.safeTransfer(msg.sender, amount);
        emit Redeemed(id, msg.sender, amount);
    }

    function _openMarket(uint64 start, uint64 closes) internal returns (uint256 id) {
        id = ++marketCount;
        Market storage m = markets[id];
        m.start = start;
        m.closes = closes;
        m.creator = msg.sender;
        emit MarketCreated(id, start, closes, msg.sender);
    }

    function _settle(uint256 id, Market storage m, Outcome result, bytes32 resolutionTx) internal {
        m.resolutionTx = resolutionTx;
        if ((result == Outcome.Yes && m.yes == 0) || (result == Outcome.No && m.no == 0)) {
            result = Outcome.Refund;
        }
        m.outcome = result;
        emit Settled(id, result, resolutionTx);
    }

    function _market(uint256 id) internal view returns (Market storage m) {
        m = markets[id];
        if (m.creator == address(0)) revert UnknownMarket();
    }
}
