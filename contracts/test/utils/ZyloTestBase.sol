// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MockAgentIdRegistry} from "../../src/mocks/MockAgentIdRegistry.sol";

abstract contract ZyloTestBase is Test {
    MockAgentIdRegistry internal registry;

    address internal admin = makeAddr("admin");
    uint256 internal alicePk = 0xA11CE;
    uint256 internal bobPk = 0xB0B;
    address internal alice; // Agent ID holder
    address internal bob; // Agent ID holder
    address internal mallory = makeAddr("mallory"); // ordinary wallet, no Agent ID

    function setUp() public virtual {
        alice = vm.addr(alicePk);
        bob = vm.addr(bobPk);
        vm.label(alice, "alice");
        vm.label(bob, "bob");
        registry = new MockAgentIdRegistry(admin);
        vm.startPrank(admin);
        registry.mint(alice);
        registry.mint(bob);
        vm.stopPrank();
    }
}

/// @dev Registry whose balanceOf always reverts, to prove the gate fails closed.
contract RevertingRegistry {
    function balanceOf(address) external pure returns (uint256) {
        revert("registry down");
    }
}

/// @dev Minimal ERC-1271 smart wallet owned by an EOA, to prove contract-wallet signatures work.
contract MockERC1271Wallet {
    address public immutable owner;

    constructor(address owner_) {
        owner = owner_;
    }

    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        (uint8 v, bytes32 r, bytes32 s) = abi.decode(signature, (uint8, bytes32, bytes32));
        return ecrecover(hash, v, r, s) == owner ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
}
