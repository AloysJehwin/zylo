// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ZyloBookingBase} from "./ZyloBookingBase.t.sol";
import {ZyloBooking} from "../../src/booking/ZyloBooking.sol";
import {AgentIdGated} from "../../src/core/AgentIdGated.sol";
import {SignedIntents} from "../../src/core/SignedIntents.sol";

/// @notice Phone check-in key: a wallet registers a key that may sign door check-ins for its
///         tickets (EIP-712 KeyCheckIn) and can do nothing else.
contract ZyloBookingCheckInKeyTest is ZyloBookingBase {
    uint256 internal id;
    address internal phone;
    uint256 internal phonePk;
    address internal bobPhone;
    uint256 internal bobPhonePk;
    uint64 internal keyExpiry;
    bytes32 internal constant CHALLENGE = keccak256("gate-7/0042");

    function setUp() public override {
        super.setUp();
        id = _createEvent();
        _book(alice, id, 2); // tickets 1, 2
        _book(bob, id, 1); // ticket 3
        _grantScanner(bytes32(id));
        (phone, phonePk) = makeAddrAndKey("alice-phone");
        (bobPhone, bobPhonePk) = makeAddrAndKey("bob-phone");
        keyExpiry = uint64(block.timestamp + 30 days);
        _setKey(alice, phone, keyExpiry);
    }

    function _setKey(address wallet, address key, uint64 expiresAt) internal {
        vm.prank(wallet);
        booking.setCheckInKey(key, expiresAt);
    }

    function _keySig(uint256 pk, uint256 ticketId, bytes32 challenge, uint64 deadline)
        internal
        view
        returns (bytes memory)
    {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, booking.hashKeyCheckIn(ticketId, challenge, deadline));
        return abi.encodePacked(r, s, v);
    }

    function _deadline() internal view returns (uint64) {
        return uint64(vm.getBlockTimestamp() + 2 minutes);
    }

    function _redeemWithKey(uint256 ticketId, bytes32 challenge, uint64 deadline, bytes memory sig) internal {
        vm.prank(scanner);
        booking.redeemWithCheckInKey(ticketId, challenge, deadline, sig);
    }

    // ------------------------------------------------------------ key management

    function test_setReplaceRevoke() public {
        (address key, uint64 exp) = booking.checkInKeyOf(alice);
        assertEq(key, phone);
        assertEq(exp, keyExpiry);

        uint64 later = uint64(block.timestamp + 90 days); // the maximum
        vm.expectEmit(address(booking));
        emit ZyloBooking.CheckInKeySet(alice, bobPhone, later);
        _setKey(alice, bobPhone, later);
        (key, exp) = booking.checkInKeyOf(alice);
        assertEq(key, bobPhone, "replaced");
        assertEq(exp, later);

        vm.expectEmit(address(booking));
        emit ZyloBooking.CheckInKeyRevoked(alice);
        vm.prank(alice);
        booking.revokeCheckInKey();
        (key, exp) = booking.checkInKeyOf(alice);
        assertEq(key, address(0));
        assertEq(exp, 0);

        // Revoking with no key set is harmless.
        vm.prank(bob);
        booking.revokeCheckInKey();
    }

    function test_setRejectsBadKeyOrExpiry() public {
        uint64 nowTs = uint64(block.timestamp);
        uint64 maxTtl = booking.MAX_CHECK_IN_KEY_TTL();
        assertEq(maxTtl, 90 days);
        vm.startPrank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.InvalidCheckInKey.selector, address(0), nowTs + 1));
        booking.setCheckInKey(address(0), nowTs + 1);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.InvalidCheckInKey.selector, bob, nowTs + 1));
        booking.setCheckInKey(bob, nowTs + 1);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.InvalidCheckInKey.selector, bobPhone, nowTs));
        booking.setCheckInKey(bobPhone, nowTs);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.InvalidCheckInKey.selector, bobPhone, nowTs - 1));
        booking.setCheckInKey(bobPhone, nowTs - 1);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloBooking.InvalidCheckInKey.selector, bobPhone, nowTs + maxTtl + 1)
        );
        booking.setCheckInKey(bobPhone, nowTs + maxTtl + 1);
        booking.setCheckInKey(bobPhone, nowTs + 1); // shortest
        booking.setCheckInKey(bobPhone, nowTs + maxTtl); // longest
        vm.stopPrank();
    }

    function testFuzz_keyExpiryBounds(uint64 expiresAt) public {
        uint256 nowTs = block.timestamp;
        bool ok = expiresAt > nowTs && expiresAt <= nowTs + 90 days;
        if (!ok) {
            vm.expectRevert(
                abi.encodeWithSelector(ZyloBooking.InvalidCheckInKey.selector, bobPhone, expiresAt)
            );
        }
        _setKey(bob, bobPhone, expiresAt);
        if (ok) {
            (address key, uint64 exp) = booking.checkInKeyOf(bob);
            assertEq(key, bobPhone);
            assertEq(exp, expiresAt);
        }
    }

    // ------------------------------------------------------------ redeem

    function test_keyCheckInHappyPath() public {
        uint64 deadline = _deadline();
        bytes memory sig = _keySig(phonePk, 1, CHALLENGE, deadline);
        vm.expectEmit(address(booking));
        emit ZyloBooking.TicketRedeemed(id, 1, alice, scanner, ZyloBooking.RedeemMethod.CheckInKey);
        _redeemWithKey(1, CHALLENGE, deadline, sig);

        (ZyloBooking.Ticket memory t, address holder) = booking.getTicket(1);
        assertEq(uint8(t.status), uint8(ZyloBooking.TicketStatus.Redeemed));
        assertEq(holder, alice);
        ZyloBooking.EventInfo memory e = _info(id);
        assertEq(e.redeemed, 1);
        assertEq(e.active, 2);
        _assertEventBooks(id);

        // The same key also checks in the wallet's other ticket.
        _redeemWithKey(
            2, keccak256("gate-7/0043"), deadline, _keySig(phonePk, 2, keccak256("gate-7/0043"), deadline)
        );
        assertEq(_info(id).redeemed, 2);
    }

    function test_digestIsEip712UnderTheBookingDomain() public view {
        bytes32 typehash = keccak256("KeyCheckIn(uint256 ticketId,bytes32 challenge,uint64 deadline)");
        assertEq(booking.KEY_CHECK_IN_TYPEHASH(), typehash);
        bytes32 domain = keccak256(
            abi.encode(
                keccak256(
                    "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
                ),
                keccak256("Zylo Booking"),
                keccak256("1"),
                block.chainid,
                address(booking)
            )
        );
        uint64 deadline = 1_800_000_123;
        bytes32 structHash = keccak256(abi.encode(typehash, uint256(7), CHALLENGE, deadline));
        assertEq(
            booking.hashKeyCheckIn(7, CHALLENGE, deadline),
            keccak256(abi.encodePacked("\x19\x01", domain, structHash))
        );
    }

    function test_wrongKeyRejected() public {
        uint64 deadline = _deadline();
        // Signed by another phone, and by the wallet's own key: only the registered key counts.
        bytes memory other = _keySig(bobPhonePk, 1, CHALLENGE, deadline);
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(SignedIntents.InvalidIntentSignature.selector, phone));
        booking.redeemWithCheckInKey(1, CHALLENGE, deadline, other);

        bytes memory walletSig = _keySig(alicePk, 1, CHALLENGE, deadline);
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(SignedIntents.InvalidIntentSignature.selector, phone));
        booking.redeemWithCheckInKey(1, CHALLENGE, deadline, walletSig);

        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(SignedIntents.InvalidIntentSignature.selector, phone));
        booking.redeemWithCheckInKey(1, CHALLENGE, deadline, hex"1234");
    }

    function test_missingRevokedReplacedOrExpiredKeyRejected() public {
        uint64 deadline = _deadline();
        // Bob never registered a key.
        bytes memory sig3 = _keySig(bobPhonePk, 3, CHALLENGE, deadline);
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NoCheckInKey.selector, bob));
        booking.redeemWithCheckInKey(3, CHALLENGE, deadline, sig3);

        // Replaced: the old phone no longer works, the new one does.
        bytes memory oldSig = _keySig(phonePk, 1, CHALLENGE, deadline);
        _setKey(alice, bobPhone, keyExpiry);
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(SignedIntents.InvalidIntentSignature.selector, bobPhone));
        booking.redeemWithCheckInKey(1, CHALLENGE, deadline, oldSig);

        // Revoked.
        vm.prank(alice);
        booking.revokeCheckInKey();
        bytes memory newSig = _keySig(bobPhonePk, 1, CHALLENGE, deadline);
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NoCheckInKey.selector, alice));
        booking.redeemWithCheckInKey(1, CHALLENGE, deadline, newSig);

        // Expired: valid through expiresAt, rejected one second later.
        _setKey(alice, phone, keyExpiry);
        vm.warp(keyExpiry + 1);
        uint64 late = _deadline();
        bytes memory lateSig = _keySig(phonePk, 1, CHALLENGE, late);
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NoCheckInKey.selector, alice));
        booking.redeemWithCheckInKey(1, CHALLENGE, late, lateSig);
        vm.warp(keyExpiry);
        _redeemWithKey(1, CHALLENGE, late, lateSig);
    }

    function test_proofIsBoundToTicketChallengeAndDeadline() public {
        uint64 deadline = _deadline();
        bytes memory sig = _keySig(phonePk, 1, CHALLENGE, deadline);
        vm.startPrank(scanner);
        vm.expectRevert(abi.encodeWithSelector(SignedIntents.InvalidIntentSignature.selector, phone));
        booking.redeemWithCheckInKey(2, CHALLENGE, deadline, sig); // another ticket of the same wallet
        vm.expectRevert(abi.encodeWithSelector(SignedIntents.InvalidIntentSignature.selector, phone));
        booking.redeemWithCheckInKey(1, keccak256("another gate"), deadline, sig);
        vm.expectRevert(abi.encodeWithSelector(SignedIntents.InvalidIntentSignature.selector, phone));
        booking.redeemWithCheckInKey(1, CHALLENGE, deadline + 1, sig);
        vm.stopPrank();

        // Alice's phone cannot check in Bob's ticket, keyed or not.
        bytes memory forBob = _keySig(phonePk, 3, CHALLENGE, deadline);
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NoCheckInKey.selector, bob));
        booking.redeemWithCheckInKey(3, CHALLENGE, deadline, forBob);
        _setKey(bob, bobPhone, keyExpiry);
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(SignedIntents.InvalidIntentSignature.selector, bobPhone));
        booking.redeemWithCheckInKey(3, CHALLENGE, deadline, forBob);
    }

    function test_staleOrOverlongDeadlineRejected() public {
        uint64 nowTs = uint64(block.timestamp);
        bytes memory stale = _keySig(phonePk, 1, CHALLENGE, nowTs - 1);
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(SignedIntents.IntentExpired.selector, nowTs - 1));
        booking.redeemWithCheckInKey(1, CHALLENGE, nowTs - 1, stale);

        bytes memory tooLong = _keySig(phonePk, 1, CHALLENGE, nowTs + 601);
        vm.prank(scanner);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloBooking.CheckInProofTooLong.selector, nowTs + 601, nowTs + 600)
        );
        booking.redeemWithCheckInKey(1, CHALLENGE, nowTs + 601, tooLong);

        _redeemWithKey(1, CHALLENGE, nowTs + 600, _keySig(phonePk, 1, CHALLENGE, nowTs + 600));
        _redeemWithKey(2, CHALLENGE, nowTs, _keySig(phonePk, 2, CHALLENGE, nowTs)); // deadline == now
    }

    function testFuzz_deadlineBounds(uint64 deadline) public {
        uint256 nowTs = block.timestamp;
        bytes memory sig = _keySig(phonePk, 1, CHALLENGE, deadline);
        if (deadline < nowTs) {
            vm.expectRevert(abi.encodeWithSelector(SignedIntents.IntentExpired.selector, deadline));
        } else if (deadline > nowTs + 600) {
            vm.expectRevert(
                abi.encodeWithSelector(ZyloBooking.CheckInProofTooLong.selector, deadline, nowTs + 600)
            );
        }
        _redeemWithKey(1, CHALLENGE, deadline, sig);
        bool ok = deadline >= nowTs && deadline <= nowTs + 600;
        (ZyloBooking.Ticket memory t,) = booking.getTicket(1);
        assertEq(t.status == ZyloBooking.TicketStatus.Redeemed, ok);
    }

    function test_onlyScannerSubmits() public {
        uint64 deadline = _deadline();
        bytes memory sig = _keySig(phonePk, 1, CHALLENGE, deadline);
        address[4] memory callers = [stranger, alice, phone, rival];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotScanner.selector, id, callers[i]));
            booking.redeemWithCheckInKey(1, CHALLENGE, deadline, sig);
        }
        // The organizer itself is a scanner for its own events.
        vm.prank(organizer);
        booking.redeemWithCheckInKey(1, CHALLENGE, deadline, sig);
    }

    function test_canceledEventRejected() public {
        uint64 deadline = _deadline();
        bytes memory sig = _keySig(phonePk, 1, CHALLENGE, deadline);
        _cancel(id);
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.EventIsCanceled.selector, id));
        booking.redeemWithCheckInKey(1, CHALLENGE, deadline, sig);
    }

    function test_returnedOrUnknownTicketRejected() public {
        uint64 deadline = _deadline();
        _return(alice, 2);
        bytes memory sig = _keySig(phonePk, 2, CHALLENGE, deadline);
        vm.prank(scanner);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloBooking.TicketNotActive.selector, 2, ZyloBooking.TicketStatus.Returned)
        );
        booking.redeemWithCheckInKey(2, CHALLENGE, deadline, sig);
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.UnknownTicket.selector, 99));
        booking.redeemWithCheckInKey(99, CHALLENGE, deadline, sig);
    }

    /// @dev A ticket redeems once, whichever method is used first.
    function test_redeemedOnceAcrossAllMethods() public {
        uint64 deadline = _deadline();
        _redeemWithKey(1, CHALLENGE, deadline, _keySig(phonePk, 1, CHALLENGE, deadline));
        bytes memory redeemed = abi.encodeWithSelector(
            ZyloBooking.TicketNotActive.selector, 1, ZyloBooking.TicketStatus.Redeemed
        );

        bytes32 fresh = keccak256("fresh");
        bytes memory again = _keySig(phonePk, 1, fresh, deadline);
        vm.prank(scanner);
        vm.expectRevert(redeemed);
        booking.redeemWithCheckInKey(1, fresh, deadline, again);

        SignedIntents.ActionIntent memory intent = _checkInIntent(alice, id, 1, fresh);
        bytes memory walletSig = _sign(alicePk, intent);
        vm.prank(scanner);
        vm.expectRevert(redeemed);
        booking.redeemWithSignature(1, fresh, intent, walletSig);

        vm.prank(alice);
        vm.expectRevert(redeemed);
        booking.presentTicket(1, fresh);

        // The other way round: a wallet-signed check-in first, then the key.
        SignedIntents.ActionIntent memory i2 = _checkInIntent(alice, id, 2, fresh);
        bytes memory s2 = _sign(alicePk, i2);
        vm.prank(scanner);
        booking.redeemWithSignature(2, fresh, i2, s2);
        bytes memory keySig2 = _keySig(phonePk, 2, CHALLENGE, deadline);
        vm.prank(scanner);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloBooking.TicketNotActive.selector, 2, ZyloBooking.TicketStatus.Redeemed)
        );
        booking.redeemWithCheckInKey(2, CHALLENGE, deadline, keySig2);
    }

    /// @dev The key can never book, return, present, refund, transfer or sign wallet intents.
    function test_keyCannotBookReturnOrMoveAnything() public {
        vm.deal(phone, 1 ether);
        vm.startPrank(phone);
        vm.expectRevert(abi.encodeWithSelector(AgentIdGated.NotAgentIdHolder.selector, phone));
        booking.book{value: PRICE}(id, 1, SITE_A);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotTicketHolder.selector, 1, phone));
        booking.returnTicket(1);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotTicketHolder.selector, 1, phone));
        booking.presentTicket(1, CHALLENGE);
        vm.expectRevert(ZyloBooking.TicketsNonTransferable.selector);
        booking.transferFrom(alice, phone, 1);
        vm.expectRevert(ZyloBooking.TicketsNonTransferable.selector);
        booking.setApprovalForAll(phone, true);
        vm.stopPrank();

        // A CHECK_IN intent "from alice" signed by the phone is not alice's signature.
        SignedIntents.ActionIntent memory intent = _checkInIntent(alice, id, 1, CHALLENGE);
        bytes memory phoneSig = _sign(phonePk, intent);
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(SignedIntents.InvalidIntentSignature.selector, alice));
        booking.redeemWithSignature(1, CHALLENGE, intent, phoneSig);

        // Even a key that holds its own Agent ID books for itself, never on the wallet's cap.
        vm.prank(admin);
        registry.mint(phone);
        vm.prank(phone);
        booking.book{value: 2 * PRICE}(id, 2, SITE_A);
        assertEq(booking.heldBy(id, alice), 2, "alice's holdings untouched");
        assertEq(booking.heldBy(id, phone), 2);

        // After a cancellation the refund still goes only to the holder.
        _cancel(id);
        vm.prank(phone);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotTicketHolder.selector, 1, phone));
        booking.claimRefund(1);
        assertEq(booking.ownerOf(1), alice);
    }
}
