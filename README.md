# Tutela

A guard for USDC loans against tokenized stocks on Aave V4 on Base. When a loan falls under its trigger, anyone can call protect: the guard repays part of the loan with a flash loan, sells a capped slice of one chosen stock above a price floor, and puts the unsold stock back into the loan.

Work in progress. Terms: [GLOSSARY.md](GLOSSARY.md). Decisions: [docs/adr/](docs/adr/).

## Run it on a copy of Base

Everything below runs on a local Anvil copy of Base mainnet at a pinned block: **62,300,000** (2026-11-25 23:46:15 UTC), set in `config/tutela.json`. Anything shown from it is labelled "Replay on a copy of Base".

Tools: Foundry (forge, anvil, cast) with solc 0.8.30, Go 1.26, Node 24.

| Step | Command |
| --- | --- |
| Start the fork (reads the fork source from `BASE_RPC_URL`, never prints it) | `./scripts/start-fork.sh` |
| Build contracts, server and keeper, page | `./scripts/build.sh` |
| Deploy the current guard to the fork | `./scripts/deploy-fork.sh` |
| Contract, server and keeper tests | `./scripts/test.sh` |
| Walking path through the page | `./scripts/page-path.sh` |
| Stop the fork | `./scripts/stop-fork.sh` |

`./scripts/deploy-fork.sh` has the host `127.0.0.1` written in it, takes only a port from `FORK_PORT` (8545 when unset, otherwise 8600 to 8699) and reads no RPC variable, so it cannot reach mainnet. `./scripts/with-fork.sh <command>` starts a fork, runs the command and always stops the fork.

The shared config in `config/` (guard address, guard ABI, fork or mainnet mode, Builder Code) is read by the server, the page and the keeper. The Builder Code there is a marked test value.

Status: walking skeleton. The guard is a stub that only reads the health factor and emits a stub receipt; the keeper is a stub that calls protect once.

## Who can use the site

The site is closed to visitors in the United States and its territories, in OFAC-sanctioned countries and regions, and when the host cannot tell where the visitor is. Only the region page and the Terms page stay open. The block covers the site, not the chain: the contracts stay open to anyone. See [docs/adr/](docs/adr/).

The IP block is best effort. Some traffic from occupied areas may appear as coming from RU, and a VPN gets around it. It is not a wallet sanctions screen.

The Terms page states the highest band, fee and tip the guard can ever use. It reads them from [docs/guard-limits.json](docs/guard-limits.json), the one place these numbers live.

## Stated limits

- A price pushed away from its 120-second mean raises the pool's fee. When that fee reaches the 2.5% band ceiling, protect refuses and waits until the fee falls: it fails closed, and the loan is not protected while it waits.

## Not in this release

- Wallet address sanctions screening.
