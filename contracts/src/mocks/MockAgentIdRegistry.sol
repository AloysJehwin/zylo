// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @notice Local/testnet stand-in for the SPACE ID Agent ID registry. NEVER deploy on mainnet:
///         the real registry is 0x60b9262456de011f7d15a54cdd8c48baaa8b022f on chain 56.
/// @dev Mirrors the properties Zylo relies on: ERC-721 `balanceOf`, one id per wallet, and
///      non-transferable tokens. The owner mints/burns to simulate claims and revocations.
contract MockAgentIdRegistry is ERC721, Ownable {
    uint256 public nextId = 1;

    error AlreadyHasAgentId(address account);
    error NonTransferable();

    constructor(address initialOwner) ERC721("Mock Agent ID", "mAI") Ownable(initialOwner) {}

    function mint(address to) external onlyOwner returns (uint256 id) {
        if (balanceOf(to) > 0) revert AlreadyHasAgentId(to);
        id = nextId++;
        // Mock only; recipients are test EOAs.
        // forge-lint: disable-next-line(unsafe-oz-erc721-mint)
        _mint(to, id);
    }

    function burn(uint256 id) external onlyOwner {
        _burn(id);
    }

    /// @dev Block transfers between two non-zero addresses (mint and burn still work).
    function _update(address to, uint256 tokenId, address auth) internal override returns (address from) {
        from = _ownerOf(tokenId);
        if (from != address(0) && to != address(0)) revert NonTransferable();
        return super._update(to, tokenId, auth);
    }
}
