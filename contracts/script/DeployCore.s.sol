// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {MockAgentIdRegistry} from "../src/mocks/MockAgentIdRegistry.sol";
import {MockERC20} from "../src/mocks/MockERC20.sol";
import {OperatorRegistry} from "../src/core/OperatorRegistry.sol";
import {AgentIdProbe} from "../src/probe/AgentIdProbe.sol";
import {ZyloBooking} from "../src/booking/ZyloBooking.sol";
import {ZyloRooms} from "../src/booking/ZyloRooms.sol";

/// @notice Deploys the shared Zylo core and writes contracts/deployments/<chainId>.json.
///
/// Local (anvil):
///   forge script contracts/script/DeployCore.s.sol --rpc-url http://127.0.0.1:8545 --broadcast \
///     --private-key <anvil test key>
/// BSC testnet (mock registry is deployed automatically):
///   forge script contracts/script/DeployCore.s.sol --rpc-url bsc_testnet --broadcast --account zylo-deployer
/// BSC mainnet (uses the real Agent ID registry; refuses anything else):
///   forge script contracts/script/DeployCore.s.sol --rpc-url bsc --broadcast --account zylo-deployer --verify
///
/// Env (all optional):
///   ZYLO_ADMIN         owner of OperatorRegistry (default: deployer)
///   AGENT_ID_REGISTRY  registry to use on non-mainnet chains (default: deploy a mock)
///   MOCK_HOLDERS       comma-separated addresses to mint mock Agent IDs to (mock only)
///   PAYMENT_TOKENS     comma-separated ERC-20s ZyloBooking accepts besides BNB (fixed at deploy)
///   USD_STABLECOINS    comma-separated 18-decimal USD stablecoins for events priced in US dollars
///                      (fixed at deploy, at most 8). Default on BSC mainnet: USDT, USDC, USD1,
///                      FDUSD. Default elsewhere: three new MockERC20 coins (USDT, USDC, FDUSD).
///   ZYLO_DEPLOYMENTS_DIR  where to write <chainId>.json (default contracts/deployments)
contract DeployCore is Script {
    address internal constant MAINNET_AGENT_ID_REGISTRY = 0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F;
    uint256 internal constant BSC_MAINNET = 56;
    // USD stablecoins on BSC mainnet (all 18 decimals there).
    address internal constant BSC_USDT = 0x55d398326f99059fF775485246999027B3197955;
    address internal constant BSC_USDC = 0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d;
    address internal constant BSC_USD1 = 0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d;
    address internal constant BSC_FDUSD = 0xc5f0f7b66764F6ec8C8Dff7BA683102295E16409;

    error MainnetRegistryMismatch(address provided);
    error RoomsAddressMismatch(address predicted, address deployed);

    function run() external {
        address deployer = msg.sender;
        address admin = vm.envOr("ZYLO_ADMIN", deployer);
        bool isMainnet = block.chainid == BSC_MAINNET;

        vm.startBroadcast();

        address registry;
        bool mock;
        if (isMainnet) {
            address provided = vm.envOr("AGENT_ID_REGISTRY", MAINNET_AGENT_ID_REGISTRY);
            if (provided != MAINNET_AGENT_ID_REGISTRY) revert MainnetRegistryMismatch(provided);
            registry = MAINNET_AGENT_ID_REGISTRY;
        } else {
            registry = vm.envOr("AGENT_ID_REGISTRY", address(0));
            if (registry == address(0)) {
                MockAgentIdRegistry m = new MockAgentIdRegistry(deployer);
                address[] memory holders = vm.envOr("MOCK_HOLDERS", ",", new address[](0));
                for (uint256 i; i < holders.length; ++i) {
                    m.mint(holders[i]);
                }
                registry = address(m);
                mock = true;
            }
        }

        OperatorRegistry operators = new OperatorRegistry(admin);
        AgentIdProbe probe = new AgentIdProbe(registry);
        address[] memory paymentTokens = vm.envOr("PAYMENT_TOKENS", ",", new address[](0));
        // Any mock coins are deployed here, before the ZyloRooms address is predicted below.
        (address[] memory stablecoins, bool mockStablecoins) = _stablecoins(isMainnet);
        // ZyloBooking trusts ZyloRooms through an immutable address and has no setter, so
        // ZyloRooms is deployed right after it at the predicted address (the deployer's next
        // nonce). ZyloRooms' constructor reverts unless booking.ROOMS() is its own address.
        address predictedRooms = vm.computeCreateAddress(deployer, vm.getNonce(deployer) + 1);
        ZyloBooking booking =
            new ZyloBooking(registry, address(operators), predictedRooms, paymentTokens, stablecoins);
        ZyloRooms rooms = new ZyloRooms(address(booking));
        if (address(rooms) != predictedRooms) revert RoomsAddressMismatch(predictedRooms, address(rooms));

        vm.stopBroadcast();

        string memory key = "deployment";
        vm.serializeUint(key, "chainId", block.chainid);
        vm.serializeAddress(key, "deployer", deployer);
        vm.serializeAddress(key, "admin", admin);
        vm.serializeBool(key, "mockAgentIdRegistry", mock);
        vm.serializeAddress(key, "agentIdRegistry", registry);
        vm.serializeAddress(key, "operatorRegistry", address(operators));
        vm.serializeUint(key, "deployedAtBlock", block.number);
        vm.serializeAddress(key, "agentIdProbe", address(probe));
        vm.serializeAddress(key, "booking", address(booking));
        vm.serializeAddress(key, "usdStablecoins", stablecoins);
        vm.serializeBool(key, "mockStablecoins", mockStablecoins);
        string memory json = vm.serializeAddress(key, "rooms", address(rooms));
        // ZYLO_DEPLOYMENTS_DIR (absolute, under contracts/deployments) keeps parallel local chains apart.
        string memory dir =
            vm.envOr("ZYLO_DEPLOYMENTS_DIR", string.concat(vm.projectRoot(), "/contracts/deployments"));
        string memory path = string.concat(dir, "/", vm.toString(block.chainid), ".json");

        console2.log("chainId           ", block.chainid);
        console2.log("agentIdRegistry   ", registry, mock ? "(MOCK)" : "");
        console2.log("operatorRegistry  ", address(operators));
        console2.log("agentIdProbe      ", address(probe));
        console2.log("booking           ", address(booking));
        console2.log("rooms             ", address(rooms));
        for (uint256 i; i < stablecoins.length; ++i) {
            console2.log("usdStablecoin     ", stablecoins[i], mockStablecoins ? "(MOCK)" : "");
        }

        // A dry run (no --broadcast) deploys nothing, so it must not record addresses that the
        // SDK and CLI would then treat as live.
        if (
            vm.isContext(VmSafe.ForgeContext.ScriptBroadcast)
                || vm.isContext(VmSafe.ForgeContext.ScriptResume)
        ) {
            vm.writeJson(json, path);
            console2.log("written           ", path);
        } else {
            console2.log("dry run: addresses above are simulated, deployments file not written");
        }
    }

    /// @dev USD_STABLECOINS if set; else the four BSC coins on mainnet, or three new mock coins
    ///      (deployed by the broadcaster) anywhere else. Mocks are never deployed on mainnet.
    function _stablecoins(bool isMainnet) internal returns (address[] memory coins, bool mock) {
        coins = vm.envOr("USD_STABLECOINS", ",", new address[](0));
        if (coins.length != 0) return (coins, false);
        if (isMainnet) {
            coins = new address[](4);
            coins[0] = BSC_USDT;
            coins[1] = BSC_USDC;
            coins[2] = BSC_USD1;
            coins[3] = BSC_FDUSD;
            return (coins, false);
        }
        coins = new address[](3);
        coins[0] = address(new MockERC20("Test USDT", "USDT", 18));
        coins[1] = address(new MockERC20("Test USDC", "USDC", 18));
        coins[2] = address(new MockERC20("Test FDUSD", "FDUSD", 18));
        mock = true;
    }
}
