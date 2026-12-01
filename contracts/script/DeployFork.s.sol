// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script} from "forge-std/Script.sol";
import {GuardStub} from "../src/GuardStub.sol";
import {TutelaGuard} from "../src/TutelaGuard.sol";
import {ISpoke} from "../src/ISpoke.sol";
import {ISpokeLoan} from "../src/AaveV4Money.sol";

interface ICLFactory {
    function getPool(address tokenA, address tokenB, int24 tickSpacing) external view returns (address);
}

/// Deploys the guard stub (protect path) and the guard with setup, top-up and revoke to the local copy of Base,
/// and records both addresses for the server, page and keeper. Run it only through scripts/deploy-fork.sh.
contract DeployFork is Script {
    /// Aave's shared position managers on Base.
    address constant GIVER = 0x9E81c2fDE4E34CAB3AB1667ca3c932dBAED95F08;
    address constant TAKER = 0x8481204E528735aF2F3391AD98f36E757A56D695;
    /// Morpho Blue on Base: the flash loan of protect.
    address constant MORPHO = 0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb;
    /// PLACEHOLDER until the pool measurements set a slice cap per stock: the same cap, in USDC, for every
    /// stock. Fork only: run() refuses any chain that is not a local Anvil node.
    uint256 constant PLACEHOLDER_SLICE_CAP = 50_000e6;
    /// PLACEHOLDER until the builder provides the fee recipient: Anvil's first dev account, the fork deployer.
    address constant PLACEHOLDER_FEE_RECIPIENT = 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266;
    /// The newer Aerodrome CL factory: one stock/USDC pool per stock at tick spacing 10 (FORK_FACTS.md, Pools).
    ICLFactory constant CL_FACTORY = ICLFactory(0x9CB220581b91b0C83223012FE69688b92aD07a76);
    int24 constant TICK_SPACING = 10;
    uint256 constant USDC_RESERVE = 7;

    function run() external {
        string memory config = vm.readFile("config/tutela.json");
        require(keccak256(bytes(vm.parseJsonString(config, ".mode"))) == keccak256("fork"), "config mode is not fork");
        ISpoke spoke = ISpoke(vm.parseJsonAddress(config, ".aave.spoke"));
        require(_isAnvil(), "PLACEHOLDER_ values: fork only");

        vm.startBroadcast();
        GuardStub guard = new GuardStub(spoke);
        TutelaGuard guardSetup = new TutelaGuard(
            address(spoke),
            GIVER,
            TAKER,
            MORPHO,
            _pools(ISpokeLoan(address(spoke))),
            _placeholderSliceCaps(),
            PLACEHOLDER_FEE_RECIPIENT,
            msg.sender
        );
        vm.stopBroadcast();

        string memory out = "deployment";
        vm.serializeString(out, "contract", "GuardStub");
        vm.serializeUint(out, "deployBlock", block.number);
        vm.serializeAddress(out, "guardSetup", address(guardSetup));
        string memory json = vm.serializeAddress(out, "guard", address(guard));
        vm.writeJson(json, "config/deployments/fork.json");
    }

    /// Each stock's pool, read from the factory at deploy; the guard fixes them for its whole life.
    function _pools(ISpokeLoan spoke) internal view returns (address[9] memory pools) {
        address usdc = spoke.getReserve(USDC_RESERVE).underlying;
        for (uint256 r; r < 9; r++) {
            if (r != USDC_RESERVE) pools[r] = CL_FACTORY.getPool(spoke.getReserve(r).underlying, usdc, TICK_SPACING);
        }
    }

    function _placeholderSliceCaps() internal pure returns (uint256[9] memory caps) {
        for (uint256 r; r < 9; r++) {
            if (r != USDC_RESERVE) caps[r] = PLACEHOLDER_SLICE_CAP;
        }
    }

    /// The node answering the script reports itself as Anvil.
    function _isAnvil() internal returns (bool) {
        bytes memory client = bytes(abi.decode(vm.rpc("web3_clientVersion", "[]"), (string)));
        bytes memory anvil = "anvil";
        if (client.length < anvil.length) return false;
        for (uint256 i; i < anvil.length; i++) {
            if (client[i] != anvil[i]) return false;
        }
        return true;
    }
}
