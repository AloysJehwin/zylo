// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Minimal view of the SPACE ID Agent ID registry (ERC-721) on BNB Smart Chain.
/// @dev Mainnet registry: 0x60b9262456de011f7d15a54cdd8c48baaa8b022f (chain 56).
///      Verified on 2026-12-07: supports ERC-721 + Metadata, NOT ERC721Enumerable, not an
///      EIP-1967 proxy. Binance documents `balanceOf(wallet) > 0` as the ownership check.
///      Because the registry is not enumerable, a holder's token id cannot be derived from
///      their address on-chain, so Zylo uses the wallet address as the identity key.
interface IAgentIdRegistry {
    function balanceOf(address owner) external view returns (uint256);
}
