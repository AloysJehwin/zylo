// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {TokenPayments} from "../src/core/TokenPayments.sol";
import {MockERC20, FeeOnTransferERC20} from "../src/mocks/MockERC20.sol";

/// @dev Exposes TokenPayments as a tiny escrow so the helpers can be tested end to end.
contract PaymentsHarness is TokenPayments {
    mapping(address user => mapping(address token => uint256)) public deposits;

    constructor(address[] memory tokens) {
        for (uint256 i; i < tokens.length; ++i) {
            _setPaymentToken(tokens[i], true);
        }
    }

    function deposit(address token, uint256 amount) external payable nonReentrant {
        _collectAndReserve(token, amount);
        deposits[msg.sender][token] += amount;
    }

    function withdraw(address token) external nonReentrant {
        uint256 amount = deposits[msg.sender][token];
        deposits[msg.sender][token] = 0; // effects before interaction
        _payoutReserved(token, msg.sender, amount);
    }

    function pay(address token, uint256 amount) external payable nonReentrant {
        _collect(token, amount); // unreserved income, e.g. ticket proceeds
    }

    function sweepSurplus(address token, address to, uint256 amount) external nonReentrant {
        _payoutSurplus(token, to, amount);
    }
}

/// @dev Tries to re-enter withdraw() while receiving native BNB.
contract ReentrantReceiver {
    PaymentsHarness internal immutable target;
    bool internal attacked;

    constructor(PaymentsHarness target_) {
        target = target_;
    }

    function depositAndWithdraw() external payable {
        target.deposit{value: msg.value}(address(0), msg.value);
        target.withdraw(address(0));
    }

    receive() external payable {
        if (!attacked) {
            attacked = true;
            target.withdraw(address(0));
        }
    }
}

contract TokenPaymentsTest is Test {
    PaymentsHarness internal pay;
    MockERC20 internal usd;
    FeeOnTransferERC20 internal feeToken;
    address internal alice = makeAddr("alice");
    address internal NATIVE = address(0);

    function setUp() public {
        usd = new MockERC20("Test USD", "tUSD", 18);
        feeToken = new FeeOnTransferERC20();
        address[] memory tokens = new address[](3);
        tokens[0] = address(usd);
        tokens[1] = NATIVE;
        tokens[2] = address(feeToken);
        pay = new PaymentsHarness(tokens);
        usd.mint(alice, 1_000e18);
        feeToken.mint(alice, 1_000e18);
        vm.deal(alice, 10 ether);
    }

    function test_erc20DepositAndWithdraw() public {
        vm.startPrank(alice);
        usd.approve(address(pay), 100e18);
        pay.deposit(address(usd), 100e18);
        assertEq(pay.totalReserved(address(usd)), 100e18);
        assertEq(pay.surplus(address(usd)), 0);
        pay.withdraw(address(usd));
        vm.stopPrank();
        assertEq(usd.balanceOf(alice), 1_000e18);
        assertEq(pay.totalReserved(address(usd)), 0);
    }

    function test_nativeDepositRequiresExactValue() public {
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(TokenPayments.IncorrectNativeValue.selector, 1 ether, 0.5 ether)
        );
        pay.deposit{value: 0.5 ether}(NATIVE, 1 ether);
    }

    function test_nativeSentWithErc20Rejected() public {
        vm.startPrank(alice);
        usd.approve(address(pay), 1e18);
        vm.expectRevert(abi.encodeWithSelector(TokenPayments.UnexpectedNativeValue.selector, 1 wei));
        pay.deposit{value: 1 wei}(address(usd), 1e18);
        vm.stopPrank();
    }

    function test_feeOnTransferTokenRejected() public {
        vm.startPrank(alice);
        feeToken.approve(address(pay), 100e18);
        vm.expectRevert(abi.encodeWithSelector(TokenPayments.ReceivedAmountMismatch.selector, 100e18, 99e18));
        pay.deposit(address(feeToken), 100e18);
        vm.stopPrank();
    }

    function test_unlistedTokenRejected() public {
        MockERC20 other = new MockERC20("Other", "OTH", 6);
        vm.expectRevert(abi.encodeWithSelector(TokenPayments.TokenNotAllowed.selector, address(other)));
        pay.deposit(address(other), 1);
    }

    function test_zeroAmountRejected() public {
        vm.expectRevert(TokenPayments.ZeroAmount.selector);
        pay.deposit(address(usd), 0);
    }

    function test_surplusSweepCannotTouchReserve() public {
        vm.startPrank(alice);
        usd.approve(address(pay), 150e18);
        pay.deposit(address(usd), 100e18); // owed back to alice
        pay.pay(address(usd), 50e18); // income
        vm.stopPrank();
        assertEq(pay.surplus(address(usd)), 50e18);

        vm.expectRevert(
            abi.encodeWithSelector(TokenPayments.InsufficientSurplus.selector, address(usd), 51e18, 50e18)
        );
        pay.sweepSurplus(address(usd), address(this), 51e18);

        pay.sweepSurplus(address(usd), address(this), 50e18);
        assertEq(usd.balanceOf(address(pay)), 100e18);
        assertEq(pay.totalReserved(address(usd)), 100e18);
    }

    function test_reentrantWithdrawBlocked() public {
        ReentrantReceiver attacker = new ReentrantReceiver(pay);
        vm.prank(alice);
        pay.deposit{value: 1 ether}(NATIVE, 1 ether); // honest funds in the pot
        vm.expectRevert(); // inner withdraw hits nonReentrant -> native transfer fails -> whole tx reverts
        attacker.depositAndWithdraw{value: 1 ether}();
        // the honest deposit is intact
        assertEq(pay.totalReserved(NATIVE), 1 ether);
        assertEq(address(pay).balance, 1 ether);
    }

    /// @dev Invariant-style fuzz: whatever deposits/withdrawals happen, the contract always
    ///      holds at least what it owes.
    function testFuzz_balanceAlwaysCoversReserve(uint96[5] memory amounts, uint8 withdrawMask) public {
        address[5] memory users;
        for (uint256 i; i < 5; ++i) {
            users[i] = address(uint160(0x1000 + i));
            uint256 amt = bound(amounts[i], 1, 1e24);
            usd.mint(users[i], amt);
            vm.startPrank(users[i]);
            usd.approve(address(pay), amt);
            pay.deposit(address(usd), amt);
            vm.stopPrank();
        }
        for (uint256 i; i < 5; ++i) {
            if (withdrawMask & (1 << i) != 0) {
                vm.prank(users[i]);
                pay.withdraw(address(usd));
            }
            assertGe(usd.balanceOf(address(pay)), pay.totalReserved(address(usd)));
        }
    }
}
