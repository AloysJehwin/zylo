// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

/// @title SignedIntents
/// @notice Shared EIP-712 verification for off-chain approvals signed by a wallet, e.g.
///         - a ticket holder proving wallet control at a venue (check-in challenge),
///         - a receiver accepting exact agreement terms,
///         - a customer confirming collection at a fulfillment station.
/// @dev Binance Agentic Wallet supports EIP-712 (`baw sign-message --signType EIP712`) but not
///      EIP-191 personal_sign, so every off-chain approval in Zylo is EIP-712 typed data.
///      Replay protection: domain binds chainId + verifying contract; each signer has unordered
///      nonces (random 256-bit values suit one-shot challenges); every intent has a deadline.
///      SignatureChecker accepts EOA signatures (Agentic Wallet is an EOA as of 2026-12-07)
///      and ERC-1271 contract wallets. ECDSA rejects malleable high-s signatures.
abstract contract SignedIntents is EIP712 {
    /// @notice Generic intent used by core flows. Products may define their own typed structs
    ///         and call `_consumeIntent` directly with that struct hash.
    struct ActionIntent {
        address signer;
        string action; // human-readable verb shown in the wallet preview, e.g. "CHECK_IN"
        bytes32 scope; // what the intent is about: event id, agreement id, campaign id...
        bytes32 payloadHash; // keccak256 of action-specific data (ticket id, terms hash, ...)
        uint256 nonce;
        uint256 deadline; // unix seconds
    }

    bytes32 public constant ACTION_INTENT_TYPEHASH = keccak256(
        "ActionIntent(address signer,string action,bytes32 scope,bytes32 payloadHash,uint256 nonce,uint256 deadline)"
    );

    mapping(address signer => mapping(uint256 nonce => bool used)) private _usedNonces;

    event IntentConsumed(address indexed signer, uint256 indexed nonce, bytes32 indexed digest);
    event NonceInvalidated(address indexed signer, uint256 indexed nonce);

    error IntentExpired(uint256 deadline);
    error IntentNonceUsed(address signer, uint256 nonce);
    error InvalidIntentSignature(address signer);
    error UnexpectedIntentAction(string action);

    constructor(string memory name, string memory version) EIP712(name, version) {}

    /// @notice Has `signer` already used (or cancelled) `nonce`?
    function isNonceUsed(address signer, uint256 nonce) public view returns (bool) {
        return _usedNonces[signer][nonce];
    }

    /// @notice Cancel an unused nonce so a signed-but-unsubmitted intent can never be used.
    function invalidateNonce(uint256 nonce) external {
        if (_usedNonces[msg.sender][nonce]) revert IntentNonceUsed(msg.sender, nonce);
        _usedNonces[msg.sender][nonce] = true;
        emit NonceInvalidated(msg.sender, nonce);
    }

    function hashActionIntentStruct(ActionIntent calldata intent) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                ACTION_INTENT_TYPEHASH,
                intent.signer,
                keccak256(bytes(intent.action)),
                intent.scope,
                intent.payloadHash,
                intent.nonce,
                intent.deadline
            )
        );
    }

    /// @notice The EIP-712 digest a wallet signs for `intent` under this contract's domain.
    function hashActionIntent(ActionIntent calldata intent) public view returns (bytes32) {
        return _hashTypedDataV4(hashActionIntentStruct(intent));
    }

    /// @notice Gas-free check an app or agent can run (eth_call) before submitting.
    /// @return valid True when the signature matches, the deadline has not passed and the
    ///               nonce is unused.
    function verifyActionIntent(ActionIntent calldata intent, bytes calldata signature)
        external
        view
        returns (bool valid, bytes32 digest)
    {
        digest = hashActionIntent(intent);
        // Deadlines are minutes-to-days long; validator timestamp drift (seconds) is irrelevant.
        // forge-lint: disable-next-line(block-timestamp)
        valid = block.timestamp <= intent.deadline && !_usedNonces[intent.signer][intent.nonce]
            && SignatureChecker.isValidSignatureNow(intent.signer, digest, signature);
    }

    /// @dev Verifies and consumes a generic ActionIntent; reverts unless `intent.action`
    ///      equals `expectedAction` so one signed verb cannot be replayed as another.
    function _consumeActionIntent(
        ActionIntent calldata intent,
        string memory expectedAction,
        bytes calldata signature
    ) internal returns (bytes32 digest) {
        if (keccak256(bytes(intent.action)) != keccak256(bytes(expectedAction))) {
            revert UnexpectedIntentAction(intent.action);
        }
        return _consumeIntent(
            intent.signer, hashActionIntentStruct(intent), intent.nonce, intent.deadline, signature
        );
    }

    /// @dev Core check used by every signed flow. Effects (nonce marked used) happen before the
    ///      caller performs any external interaction.
    function _consumeIntent(
        address signer,
        bytes32 structHash,
        uint256 nonce,
        uint256 deadline,
        bytes calldata signature
    ) internal returns (bytes32 digest) {
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp > deadline) revert IntentExpired(deadline);
        if (_usedNonces[signer][nonce]) revert IntentNonceUsed(signer, nonce);
        digest = _hashTypedDataV4(structHash);
        if (!SignatureChecker.isValidSignatureNow(signer, digest, signature)) {
            revert InvalidIntentSignature(signer);
        }
        _usedNonces[signer][nonce] = true;
        emit IntentConsumed(signer, nonce, digest);
    }
}
