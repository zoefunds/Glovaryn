// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";

contract AutoCashoutRules {
    using EnumerableSet for EnumerableSet.UintSet;

    struct Rule {
        uint256 threshold;
        uint64 revision;
        bool atOrBelow;
    }

    address public immutable sportsbook = msg.sender;
    EnumerableSet.UintSet private armed;
    mapping(uint256 => Rule) public rules;

    error Unauthorized();
    error InvalidPage();

    function configure(uint256 id, uint256 threshold, bool atOrBelow) external returns (uint64 revision) {
        if (msg.sender != sportsbook) revert Unauthorized();
        revision = rules[id].revision + 1;
        rules[id] = Rule(threshold, revision, atOrBelow);
        if (threshold > 0) armed.add(id);
        else armed.remove(id);
    }

    function clear(uint256 id) external {
        if (msg.sender != sportsbook) revert Unauthorized();
        if (armed.remove(id)) rules[id].threshold = 0;
    }

    function active(uint256 offset, uint256 limit) external view returns (uint256 total, uint256[] memory ids) {
        if (limit > 16) revert InvalidPage();
        total = armed.length();
        if (offset >= total) return (total, new uint256[](0));
        uint256 remaining = total - offset;
        ids = armed.values(offset, offset + (remaining < limit ? remaining : limit));
    }
}
