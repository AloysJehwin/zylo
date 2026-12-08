// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title TokenPayments
/// @notice Shared payment accounting: allowlisted tokens, exact-amount collection, and a
///         per-token "reserved" ledger for funds the contract owes to users (escrow deposits,
///         refund reserves). Anything above the reserve is surplus that product logic may
///         release (e.g. organizer proceeds); reserved funds can only leave via `_payoutReserved`.
/// @dev `NATIVE` (address(0)) means BNB. Collection checks the actual balance change, so
///      fee-on-transfer or rebasing tokens are rejected instead of silently under-funding.
///      Product contracts must mark their external fund-moving functions `nonReentrant` and
///      update their own state before calling the payout helpers.
abstract contract TokenPayments is ReentrancyGuard {
    using SafeERC20 for IERC20;

    address public constant NATIVE = address(0);

    mapping(address token => bool allowed) public isPaymentToken;
    mapping(address token => uint256 amount) public totalReserved;

    event PaymentTokenSet(address indexed token, bool allowed);

    error TokenNotAllowed(address token);
    error ZeroAmount();
    error IncorrectNativeValue(uint256 expected, uint256 received);
    error UnexpectedNativeValue(uint256 received);
    error ReceivedAmountMismatch(uint256 expected, uint256 received);
    error InsufficientReserve(address token, uint256 requested, uint256 reserved);
    error InsufficientSurplus(address token, uint256 requested, uint256 available);
    error NativeTransferFailed(address to, uint256 amount);

    /// @notice Tokens held but not owed to anyone.
    function surplus(address token) public view returns (uint256) {
        uint256 bal = _balanceOf(token);
        uint256 reserved = totalReserved[token];
        return bal > reserved ? bal - reserved : 0;
    }

    function _setPaymentToken(address token, bool allowed) internal {
        isPaymentToken[token] = allowed;
        emit PaymentTokenSet(token, allowed);
    }

    /// @dev Pulls exactly `amount` of `token` from msg.sender (who must have approved this
    ///      contract), or checks `msg.value == amount` for native BNB. Reverts on any shortfall.
    ///      Always the caller: funds are never pulled from a third party's standing approval.
    function _collect(address token, uint256 amount) internal {
        if (!isPaymentToken[token]) revert TokenNotAllowed(token);
        if (amount == 0) revert ZeroAmount();
        if (token == NATIVE) {
            if (msg.value != amount) revert IncorrectNativeValue(amount, msg.value);
            return;
        }
        if (msg.value != 0) revert UnexpectedNativeValue(msg.value);
        uint256 before = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = IERC20(token).balanceOf(address(this)) - before;
        if (received != amount) revert ReceivedAmountMismatch(amount, received);
    }

    function _collectAndReserve(address token, uint256 amount) internal {
        _collect(token, amount);
        totalReserved[token] += amount;
    }

    /// @dev Moves already-held surplus into the reserve (e.g. organizer-funded refund pool).
    ///      Product contracts may call this and `_payoutReserved` in short, bounded loops (one
    ///      per room member or per accepted coin); any failure must abort the whole call.
    function _reserveFromSurplus(address token, uint256 amount) internal {
        uint256 available = surplus(token);
        // forge-lint: disable-next-line(require-revert-in-loop)
        if (amount > available) revert InsufficientSurplus(token, amount, available);
        totalReserved[token] += amount;
    }

    /// @dev Pays out funds that were owed (reserved). Decrements the reserve first.
    function _payoutReserved(address token, address to, uint256 amount) internal {
        uint256 reserved = totalReserved[token];
        // forge-lint: disable-next-line(require-revert-in-loop)
        if (amount > reserved) revert InsufficientReserve(token, amount, reserved);
        totalReserved[token] = reserved - amount;
        _send(token, to, amount);
    }

    /// @dev Pays out surplus only; can never touch reserved funds.
    function _payoutSurplus(address token, address to, uint256 amount) internal {
        uint256 available = surplus(token);
        if (amount > available) revert InsufficientSurplus(token, amount, available);
        _send(token, to, amount);
    }

    function _send(address token, address to, uint256 amount) private {
        if (amount == 0) return;
        if (token == NATIVE) {
            // Destination is chosen by product logic (bound recipient, refund owner), never by input.
            // forge-lint: disable-next-line(arbitrary-send-eth,calls-loop)
            (bool ok,) = to.call{value: amount}("");
            // forge-lint: disable-next-line(require-revert-in-loop)
            if (!ok) revert NativeTransferFailed(to, amount);
        } else {
            IERC20(token).safeTransfer(to, amount);
        }
    }

    function _balanceOf(address token) private view returns (uint256) {
        // forge-lint: disable-next-line(calls-loop)
        return token == NATIVE ? address(this).balance : IERC20(token).balanceOf(address(this));
    }
}
