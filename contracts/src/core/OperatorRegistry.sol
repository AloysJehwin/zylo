// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title OperatorRegistry
/// @notice Shared registry of approved businesses (organizers, merchants, evaluators) and the
///         staff wallets they delegate scoped roles to (scanners, fulfillment stations...).
/// @dev Agent ID is not business verification (KYB). The registry owner approves operators
///      off-chain under a disclosed process and records only a hash of that evidence
///      (`attestationRef`); no documents or personal data go on-chain.
///      The owner can approve and revoke operators but has no power over any funds: product
///      contracts must not give this registry's owner a withdrawal path.
contract OperatorRegistry is Ownable2Step {
    struct Operator {
        bool active;
        uint64 approvedAt;
        bytes32 attestationRef; // hash of off-chain approval / KYB evidence
    }

    /// @notice Use as `scope` to grant a role across all of an operator's scopes.
    bytes32 public constant ANY_SCOPE = bytes32(0);

    mapping(address operator => Operator) private _operators;
    mapping(bytes32 grantKey => bool granted) private _grants;

    event OperatorApproved(address indexed operator, bytes32 attestationRef);
    event OperatorRevoked(address indexed operator, bytes32 reasonRef);
    event RoleGranted(address indexed operator, bytes32 indexed role, bytes32 indexed scope, address account);
    event RoleRevoked(address indexed operator, bytes32 indexed role, bytes32 indexed scope, address account);

    error NotActiveOperator(address account);
    error ZeroAddress();

    constructor(address initialOwner) Ownable(initialOwner) {}

    // ---------------------------------------------------------------- owner: operator lifecycle

    function approveOperator(address operator, bytes32 attestationRef) external onlyOwner {
        if (operator == address(0)) revert ZeroAddress();
        // uint64 seconds overflow in ~584 billion years.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint64 nowTs = uint64(block.timestamp);
        _operators[operator] = Operator({active: true, approvedAt: nowTs, attestationRef: attestationRef});
        emit OperatorApproved(operator, attestationRef);
    }

    /// @dev Revocation disables the operator and, through `hasRole`, every role it delegated.
    ///      Products must keep already-owed refunds reachable after revocation.
    function revokeOperator(address operator, bytes32 reasonRef) external onlyOwner {
        if (!_operators[operator].active) revert NotActiveOperator(operator);
        _operators[operator].active = false;
        emit OperatorRevoked(operator, reasonRef);
    }

    // ---------------------------------------------------------------- operator: delegation

    function grantRole(bytes32 role, bytes32 scope, address account) external {
        if (!_operators[msg.sender].active) revert NotActiveOperator(msg.sender);
        if (account == address(0)) revert ZeroAddress();
        _grants[_grantKey(msg.sender, role, scope, account)] = true;
        emit RoleGranted(msg.sender, role, scope, account);
    }

    /// @dev Allowed even after the operator itself is revoked, so it can clean up.
    function revokeRole(bytes32 role, bytes32 scope, address account) external {
        _grants[_grantKey(msg.sender, role, scope, account)] = false;
        emit RoleRevoked(msg.sender, role, scope, account);
    }

    // ---------------------------------------------------------------- views

    function isActiveOperator(address operator) public view returns (bool) {
        return _operators[operator].active;
    }

    function getOperator(address operator) external view returns (Operator memory) {
        return _operators[operator];
    }

    /// @notice Can `account` act with `role` on `scope` on behalf of `operator`?
    /// @dev The operator itself holds every role on its own scopes. A grant on ANY_SCOPE covers
    ///      all scopes. Always false once the operator is revoked.
    function hasRole(address operator, bytes32 role, bytes32 scope, address account)
        public
        view
        returns (bool)
    {
        if (!_operators[operator].active) return false;
        if (account == operator) return true;
        return _grants[_grantKey(operator, role, scope, account)]
            || _grants[_grantKey(operator, role, ANY_SCOPE, account)];
    }

    function _grantKey(address operator, bytes32 role, bytes32 scope, address account)
        private
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(operator, role, scope, account));
    }
}
