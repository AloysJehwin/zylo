// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {OperatorRegistry} from "../src/core/OperatorRegistry.sol";
import {ZyloBooking} from "../src/booking/ZyloBooking.sol";

/// @notice LOCAL / TESTNET ONLY. Approves the broadcaster as a demo organizer (it must own the
///         OperatorRegistry), creates four demo events and optionally grants a scanner role.
///         Event 4 is a fictional match for friends' rooms with the "full refund until 3 hours
///         before, then the organizer is paid" preset.
///   forge script contracts/script/SeedDemo.s.sol --rpc-url <rpc> --broadcast --private-key <anvil key>
/// Env: DEMO_SCANNER (optional) wallet that may redeem tickets for all of the organizer's events.
///      ZYLO_DEPLOYMENTS_DIR (optional) as in DeployCore.
contract SeedDemo is Script {
    error RefusingMainnet();

    function run() external {
        if (block.chainid == 56) revert RefusingMainnet();
        string memory dir =
            vm.envOr("ZYLO_DEPLOYMENTS_DIR", string.concat(vm.projectRoot(), "/contracts/deployments"));
        string memory json = vm.readFile(string.concat(dir, "/", vm.toString(block.chainid), ".json"));
        OperatorRegistry ops = OperatorRegistry(vm.parseJsonAddress(json, ".operatorRegistry"));
        ZyloBooking booking = ZyloBooking(vm.parseJsonAddress(json, ".booking"));
        address scanner = vm.envOr("DEMO_SCANNER", address(0));

        vm.startBroadcast();
        address organizer = msg.sender;
        if (!ops.isActiveOperator(organizer)) {
            ops.approveOperator(organizer, keccak256("zylo demo organizer (local seed)"));
        }

        uint64 t = uint64(block.timestamp);
        uint256 meetup = booking.createEvent(
            _params(
                "Zylo Community Meetup",
                '{"venue":"Zylo Demo Hall, Bengaluru (demo venue)","description":"Free community meetup. Two seats per Agent ID.","startsAt":"in 30 days"}',
                0,
                50,
                2,
                0,
                t
            )
        );
        uint256 concert = booking.createEvent(
            _params(
                "Indie Night Live",
                '{"venue":"Zylo Demo Stage, Bengaluru (demo venue)","description":"Paid in BNB. 5% fee on voluntary returns.","startsAt":"in 30 days"}',
                0.001 ether,
                100,
                2,
                500,
                t
            )
        );
        uint256 tiny = booking.createEvent(
            _params(
                "Tiny Room Session",
                '{"venue":"Secret location, Bengaluru","description":"Two seats only: join the waitlist when it sells out.","startsAt":"in 30 days"}',
                0,
                2,
                1,
                0,
                t
            )
        );
        ZyloBooking.EventParams memory matchParams = _params(
            unicode"Bengaluru Blazers vs Chennai Cyclones · demo",
            '{"venue":"Demo Arena (fictional)","description":"Fictional exhibition match for the Zylo demo. Book with friends in a room. Full refund until 3 hours before the start.","startsAt":"in 30 days"}',
            0.002 ether,
            40,
            2,
            0,
            t
        );
        matchParams.returnDeadline = matchParams.startsAt - 3 hours;
        matchParams.salesEnd = matchParams.returnDeadline;
        uint256 demoMatch = booking.createEvent(matchParams);
        if (scanner != address(0)) ops.grantRole(booking.SCANNER_ROLE(), ops.ANY_SCOPE(), scanner);
        vm.stopBroadcast();

        console2.log("organizer", organizer);
        console2.log("events   ", meetup, concert, tiny);
        console2.log("match    ", demoMatch);
        if (scanner != address(0)) console2.log("scanner  ", scanner);
    }

    function _params(
        string memory name,
        string memory detailsJson,
        uint128 price,
        uint32 capacity,
        uint16 cap,
        uint16 returnFeeBps,
        uint64 t
    ) internal pure returns (ZyloBooking.EventParams memory p) {
        p.name = name;
        p.detailsURI = string.concat("data:application/json,", detailsJson);
        p.detailsHash = keccak256(bytes(detailsJson));
        p.paymentToken = address(0);
        p.price = price;
        p.capacity = capacity;
        p.perWalletCap = cap;
        p.returnFeeBps = returnFeeBps;
        p.salesStart = t;
        p.salesEnd = t + 29 days;
        p.returnDeadline = t + 29 days;
        p.startsAt = t + 30 days;
        p.offerWindow = 0;
    }
}
