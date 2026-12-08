// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {OperatorRegistry} from "../src/core/OperatorRegistry.sol";
import {ZyloBooking} from "../src/booking/ZyloBooking.sol";
import {MockERC20} from "../src/mocks/MockERC20.sol";

/// @notice LOCAL / TESTNET ONLY. Approves the broadcaster as a demo organizer (it must own the
///         OperatorRegistry), creates the demo events and optionally grants a scanner role.
///         Event 4 is a fictional match for friends' rooms with the "full refund until 3 hours
///         before, then the organizer is paid" preset. When the deployment has USD stablecoins,
///         event 5 is priced in US dollars ($5, any of them); when those are DeployCore's mock
///         coins, each demo wallet also gets 1,000 of every coin.
///   forge script contracts/script/SeedDemo.s.sol --rpc-url <rpc> --broadcast --private-key <anvil key>
/// Env: DEMO_SCANNER (optional) wallet that may redeem tickets for all of the organizer's events.
///      DEMO_COIN_HOLDERS (optional) comma-separated wallets to mint mock coins to; default
///        anvil accounts #0-#5.
///      ZYLO_DEPLOYMENTS_DIR (optional) as in DeployCore.
contract SeedDemo is Script {
    error RefusingMainnet();

    uint256 internal constant MOCK_COIN_GRANT = 1_000e18;

    function run() external {
        if (block.chainid == 56) revert RefusingMainnet();
        string memory dir =
            vm.envOr("ZYLO_DEPLOYMENTS_DIR", string.concat(vm.projectRoot(), "/contracts/deployments"));
        string memory json = vm.readFile(string.concat(dir, "/", vm.toString(block.chainid), ".json"));
        OperatorRegistry ops = OperatorRegistry(vm.parseJsonAddress(json, ".operatorRegistry"));
        ZyloBooking booking = ZyloBooking(vm.parseJsonAddress(json, ".booking"));
        address scanner = vm.envOr("DEMO_SCANNER", address(0));
        // Deployments written before stablecoin support have neither key.
        address[] memory coins = vm.keyExistsJson(json, ".usdStablecoins")
            ? vm.parseJsonAddressArray(json, ".usdStablecoins")
            : new address[](0);
        bool mockCoins =
            vm.keyExistsJson(json, ".mockStablecoins") && vm.parseJsonBool(json, ".mockStablecoins");
        address[] memory coinHolders = vm.envOr("DEMO_COIN_HOLDERS", ",", _anvilAccounts());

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
        uint256 dollarEvent;
        if (coins.length != 0) {
            ZyloBooking.EventParams memory usdParams = _params(
                "Zylo Dollar Night",
                '{"venue":"Zylo Demo Hall, Bengaluru (demo venue)","description":"Priced in US dollars: pay $5 in any supported stablecoin. 5% fee on voluntary returns.","startsAt":"in 30 days"}',
                5e18,
                80,
                2,
                500,
                t
            );
            usdParams.paymentToken = booking.ANY_USD();
            dollarEvent = booking.createEvent(usdParams);
        }
        if (mockCoins) {
            for (uint256 i; i < coins.length; ++i) {
                for (uint256 j; j < coinHolders.length; ++j) {
                    MockERC20(coins[i]).mint(coinHolders[j], MOCK_COIN_GRANT);
                }
            }
        }
        if (scanner != address(0)) ops.grantRole(booking.SCANNER_ROLE(), ops.ANY_SCOPE(), scanner);
        vm.stopBroadcast();

        console2.log("organizer", organizer);
        console2.log("events   ", meetup, concert, tiny);
        console2.log("match    ", demoMatch);
        if (dollarEvent != 0) console2.log("usd event", dollarEvent);
        if (mockCoins) console2.log("minted 1000 of each mock coin to", coinHolders.length, "wallets");
        if (scanner != address(0)) console2.log("scanner  ", scanner);
    }

    /// @dev anvil's default accounts #0-#5 (public test keys).
    function _anvilAccounts() internal pure returns (address[] memory a) {
        a = new address[](6);
        a[0] = 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266;
        a[1] = 0x70997970C51812dc3A010C7d01b50e0d17dc79C8;
        a[2] = 0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC;
        a[3] = 0x90F79bf6EB2c4f870365E785982E1f101E93b906;
        a[4] = 0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65;
        a[5] = 0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc;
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
