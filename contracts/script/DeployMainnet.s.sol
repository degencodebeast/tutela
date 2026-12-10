// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {TutelaGuard} from "../src/TutelaGuard.sol";
import {ISpokeLoan} from "../src/AaveV4Money.sol";

interface ICLFactoryPools {
    function getPool(address tokenA, address tokenB, int24 tickSpacing) external view returns (address);
}

/// Deploys the guard to Base mainnet. Only the builder runs it with --broadcast, signing with their own forge flags at
/// run time: this file reads no key, mnemonic or keystore, and names no node address. See docs/deploy-mainnet.md.
///
/// The fee recipient is the builder's wallet, FEE_RECIPIENT below (the guard's immutable feeRecipient, fixed for its
/// life). One input from the environment, an address only: TUTELA_OWNER (may only lower the fee, the slice caps and set
/// the minimum tip in its bounds).
///
/// Before any deploy the script refuses: a zero address, a known placeholder value (every placeholder is named
/// PLACEHOLDER_, and none may reach mainnet), a fee recipient that is also the owner, the deployer or the keeper
/// (KEEPER), an owner that is the keeper, a chain other than Base, and a pool the factory does not name. Without
/// --broadcast (the dry run) it simulates the deploy, prints every constructor value and every value the deployed guard
/// would hold, and prints one "intended:" JSON line for scripts/check-guard.sh.
contract DeployMainnet is Script {
    error ZeroAddress(string name);
    error PlaceholderValue(string name, address value);
    error NotBase(uint256 chainId);
    error PoolNotTheFactorys(uint256 reserveId, address named, address factory);
    error CapOnTheUsdcReserve(uint256 cap);
    /// A cap of 0 turns a stock off; that must be a deliberate change of this file, never a missing measurement.
    error ZeroCap(uint256 reserveId);
    /// The fee recipient may not hold another role.
    error FeeRecipientIsAlso(string role, address value);
    /// The owner may not be the keeper's gas wallet: that key lives on a server and signs protects only.
    error OwnerIsTheKeeper(address value);

    uint256 constant BASE_CHAIN_ID = 8453;
    address constant SPOKE = 0x17905Db0e4A3514467539956c084180616AE7B8D;
    /// Aave's shared position managers on Base.
    address constant GIVER = 0x9E81c2fDE4E34CAB3AB1667ca3c932dBAED95F08;
    address constant TAKER = 0x8481204E528735aF2F3391AD98f36E757A56D695;
    /// Morpho Blue on Base: the flash loan of protect.
    address constant MORPHO = 0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb;
    address constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    uint256 constant USDC_RESERVE = 7;
    /// The newer Aerodrome CL factory, tick spacing 10 (FORK_FACTS.md, Pools).
    address constant CL_FACTORY = 0x9CB220581b91b0C83223012FE69688b92aD07a76;
    int24 constant TICK_SPACING = 10;

    /// The fork deploy's fee recipient and owner (contracts/script/DeployFork.s.sol PLACEHOLDER_FEE_RECIPIENT, Anvil's
    /// first dev account). No mainnet value may equal it.
    address constant FORK_PLACEHOLDER_FEE_RECIPIENT = 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266;

    /// The builder's fee recipient: a plain wallet on Base (no code, nonce 0, read 2026-12-09).
    address public constant FEE_RECIPIENT = 0xEc65A0d179538B1BB534a977293a02fB990cfE29;
    /// The keeper's gas wallet (config/tutela.mainnet.json keeper.address; scripts/deploy-mainnet.test.sh checks they agree).
    address public constant KEEPER = 0xCd7c69936C854757A70649E824CE47cCcD95B9f9;

    /// Slice cap per reserve id, in USDC of repay (6 decimals): 80% of the largest slice that filled at the oracle price,
    /// rounded down to 1,000 USDC (room for a pool pushed against the sale; a lower cap only means more, smaller
    /// protects). Measured at Base blocks 68,199,564 and 68,535,732 (2026-12-09 and 2026-12-10) by
    /// contracts/test/pools/DeployCaps.t.sol. A cap is an upper bound only: the owner can only lower it. METAc keeps its
    /// earlier value: it sends at least as much as its new 80% value at a calm pool and at a 2.0% pool fee (FORK_FACTS.md,
    /// Deploy caps).
    uint256 constant CAP_AAPLC = 150_000e6;
    uint256 constant CAP_AMZNC = 449_000e6;
    uint256 constant CAP_GOOGLC = 359_000e6;
    uint256 constant CAP_METAC = 293_000e6;
    uint256 constant CAP_MSFTC = 117_000e6;
    uint256 constant CAP_NVDAC = 379_000e6;
    uint256 constant CAP_TSLAC = 84_000e6;
    uint256 constant CAP_SPCXC = 257_000e6;

    struct Values {
        address spoke;
        address giver;
        address taker;
        address morpho;
        address[9] pools;
        uint256[9] sliceCaps;
        address feeRecipient;
        address owner;
    }

    function run() external returns (TutelaGuard guard) {
        Values memory v = values(FEE_RECIPIENT, vm.envAddress("TUTELA_OWNER"));
        check(v, msg.sender);
        checkChain();
        vm.startBroadcast();
        guard = new TutelaGuard(v.spoke, v.giver, v.taker, v.morpho, v.pools, v.sliceCaps, v.feeRecipient, v.owner);
        vm.stopBroadcast();
        _print(v, guard);
    }

    /// The constructor values: fixed constants, the fee recipient (FEE_RECIPIENT in run) and the owner from the environment.
    function values(address feeRecipient, address owner) public pure returns (Values memory v) {
        v.spoke = SPOKE;
        v.giver = GIVER;
        v.taker = TAKER;
        v.morpho = MORPHO;
        v.pools = pools();
        v.sliceCaps = sliceCaps();
        v.feeRecipient = feeRecipient;
        v.owner = owner;
    }

    /// Refuses a zero address, a placeholder value, a fee recipient that is also the owner, the deployer or the keeper, a cap on the
    /// USDC reserve, a stock without its pool or with a 0 cap. The deployer is the account that sends the deploy.
    function check(Values memory v, address deployer) public pure {
        _address("spoke", v.spoke);
        _address("giver", v.giver);
        _address("taker", v.taker);
        _address("morpho", v.morpho);
        _address("feeRecipient", v.feeRecipient);
        _address("owner", v.owner);
        if (v.feeRecipient == v.owner) revert FeeRecipientIsAlso("owner", v.feeRecipient);
        if (v.feeRecipient == deployer) revert FeeRecipientIsAlso("deployer", v.feeRecipient);
        if (v.feeRecipient == KEEPER) revert FeeRecipientIsAlso("keeper", v.feeRecipient);
        if (v.owner == KEEPER) revert OwnerIsTheKeeper(v.owner);
        if (v.sliceCaps[USDC_RESERVE] != 0) revert CapOnTheUsdcReserve(v.sliceCaps[USDC_RESERVE]);
        for (uint256 r; r < 9; r++) {
            if (r == USDC_RESERVE) continue;
            _address(string.concat("pool ", vm.toString(r)), v.pools[r]);
            if (v.sliceCaps[r] == 0) revert ZeroCap(r);
        }
    }

    /// On the node: the chain is Base, and each named pool is the one the factory names for that stock and USDC.
    function checkChain() public view {
        if (block.chainid != BASE_CHAIN_ID) revert NotBase(block.chainid);
        address[9] memory named = pools();
        for (uint256 r; r < 9; r++) {
            if (r == USDC_RESERVE) continue;
            address factory =
                ICLFactoryPools(CL_FACTORY).getPool(ISpokeLoan(SPOKE).getReserve(r).underlying, USDC, TICK_SPACING);
            if (factory != named[r]) revert PoolNotTheFactorys(r, named[r], factory);
        }
    }

    /// Each stock's one stock/USDC pool (FORK_FACTS.md, Pools); 0 for the USDC reserve.
    function pools() public pure returns (address[9] memory p) {
        p[0] = 0xF5FCB9CDAFcE67d50AfEf298F88E709d2B946BA6; // AAPLc
        p[1] = 0x532e0F46d1e528507FC9454d5847C231f23bDDf6; // AMZNc
        p[2] = 0x16c70F04C3080a127486Cdf5a4C33c066bBF47C3; // GOOGLc
        p[3] = 0xd072410fa13D242e1d53721Bcf7AF02e3455DC96; // METAc
        p[4] = 0x2740C0faAb738F6e346e545fDE02aEF9B1A01ee7; // MSFTc
        p[5] = 0xF668e21993f0ACd7ab00BB1cFbAeD0df28A3C8EC; // NVDAc
        p[6] = 0x7A33000372f3F028f074182CCb9d16cBEEfBF920; // TSLAc
        p[8] = 0x880dB7Dda4407D99508574E680d067D1164B3cFE; // SPCXc
    }

    function sliceCaps() public pure returns (uint256[9] memory c) {
        c[0] = CAP_AAPLC;
        c[1] = CAP_AMZNC;
        c[2] = CAP_GOOGLC;
        c[3] = CAP_METAC;
        c[4] = CAP_MSFTC;
        c[5] = CAP_NVDAC;
        c[6] = CAP_TSLAC;
        c[8] = CAP_SPCXC;
    }

    function _address(string memory name, address value) internal pure {
        if (value == address(0)) revert ZeroAddress(name);
        if (value == FORK_PLACEHOLDER_FEE_RECIPIENT) revert PlaceholderValue(name, value);
    }

    /// Every constructor value, every value the deployed guard holds (read back through its getters), and the
    /// intended values as one JSON line for scripts/check-guard.sh.
    function _print(Values memory v, TutelaGuard g) internal view {
        console.log("constructor: spoke", v.spoke);
        console.log("constructor: giver", v.giver);
        console.log("constructor: taker", v.taker);
        console.log("constructor: morpho", v.morpho);
        console.log("constructor: feeRecipient", v.feeRecipient);
        console.log("constructor: owner", v.owner);
        for (uint256 r; r < 9; r++) {
            console.log(string.concat("constructor: reserve ", vm.toString(r), " pool"), v.pools[r]);
            console.log(string.concat("constructor: reserve ", vm.toString(r), " slice cap"), v.sliceCaps[r]);
        }
        console.log("guard (predicted address):", address(g));
        console.log("guard: spoke", address(g.spoke()));
        console.log("guard: giver", g.giver());
        console.log("guard: taker", address(g.taker()));
        console.log("guard: morpho", address(g.morpho()));
        console.log("guard: usdc", address(g.usdc()));
        console.log("guard: feeRecipient", g.feeRecipient());
        console.log("guard: owner", g.owner());
        console.log("guard: feeBps", g.feeBps());
        console.log("guard: minTip", g.minTip());
        string memory poolsJson = "[";
        string memory capsJson = "[";
        for (uint256 r; r < 9; r++) {
            string memory sep = r == 0 ? "" : ",";
            poolsJson = string.concat(poolsJson, sep, '"', vm.toString(g.pool(r)), '"');
            capsJson = string.concat(capsJson, sep, '"', vm.toString(g.sliceCap(r)), '"');
        }
        console.log(
            string.concat(
                'intended: {"spoke":"',
                vm.toString(address(g.spoke())),
                '","giver":"',
                vm.toString(g.giver()),
                '","taker":"',
                vm.toString(address(g.taker())),
                '","morpho":"',
                vm.toString(address(g.morpho())),
                '","usdc":"',
                vm.toString(address(g.usdc())),
                '","feeRecipient":"',
                vm.toString(g.feeRecipient()),
                '","owner":"',
                vm.toString(g.owner()),
                string.concat(
                    '","pools":',
                    poolsJson,
                    '],"sliceCaps":',
                    capsJson,
                    '],"feeBps":"',
                    vm.toString(g.feeBps()),
                    '","minTip":"',
                    vm.toString(g.minTip()),
                    '"}'
                )
            )
        );
    }
}
