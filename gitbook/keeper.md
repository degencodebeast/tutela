# The keeper

A keeper is a program that watches loans and calls protect. Tutela runs one. Anyone may run another. Protect is open to any caller, and the caller gets the tip.

Source: [GLOSSARY.md](https://github.com/degencodebeast/tutela/blob/main/GLOSSARY.md), "Keeper"; [docs/keeper-deploy-note.md](https://github.com/degencodebeast/tutela/blob/main/docs/keeper-deploy-note.md). The keeper is not running on mainnet yet: filled at mainnet deploy.

## How it runs

- The keeper watches every loan with an active rule. Before each send it simulates protect.
- It runs as one container with one program. `restart: unless-stopped` restarts it if it exits on its own.
- It signs from a key file with mode 0400. The key is never an environment value, a log line or an error.
- It keeps one protect in flight per keeper account. With several loans under their trigger, the lowest health factor goes first.
- A protect with no receipt after 100 blocks (the default, about 20 s on Base) is sent again at the same nonce with a higher fee. If the loan has recovered, the keeper cancels that nonce instead.
- It reads the guard's rule logs in bounded ranges, never past the head of the node that answers. A failed log read does not stop it from protecting the loans it knows.
- It raises alerts: `protect-stuck`, `rpc-down`, `logs-down` and `low-gas`. It pings an outside monitor after each healthy cycle.

Settings are environment values: `TUTELA_KEEPER_RPC_URL` (required), `KEEPER_KEY_FILE` (required), `TUTELA_KEEPER_BACKUP_RPC_URL`, `TUTELA_KEEPER_HEARTBEAT_URL`, `TUTELA_KEEPER_ALERT_URL`, `TUTELA_KEEPER_LOW_GAS_WEI`, `TUTELA_KEEPER_WAIT_BLOCKS`, `TUTELA_LOG_RPC_URL` (a comma-separated list of nodes for log reads only, tried in order), `TUTELA_LOG_RANGE` and `TUTELA_KEEPER_POLL_SECONDS` (default 1).

Some RPC providers answer each request from a different backend. Then two protects can be in flight. Two rare cases follow: a restart that skips the gap cancel, and a later send at the next nonce after a dropped one. The guard checks every protect against its own limits. A second send is either refused, which costs gas only, or it is a valid extra protect inside the same limits as any protect. Details: [docs/keeper-deploy-note.md](https://github.com/degencodebeast/tutela/blob/main/docs/keeper-deploy-note.md), "Load-balanced RPC providers".

## How to stop it

A stop moves no funds and changes no contract setting.

1. Run `docker compose -f backend/keeper.compose.yml stop -t 30 keeper`. Use `stop`, not `down` and not a plain kill. The compose file reads `KEEPER_KEY_HOST_FILE` and `KEEPER_TAG`, so set both to any value in the shell first, and unset them after.
2. Check the state with `docker compose -f backend/keeper.compose.yml ps -a keeper`. It must say "exited".
3. On SIGTERM the keeper ends its loop. It does not wait for a receipt and does not cancel a pending transaction. A protect that the node already holds can still mine.
4. Read the keeper account's nonce at the `latest` and `pending` tags with `cast nonce`. Equal numbers mean nothing is pending.
5. A restart cancels each gap nonce first, then runs as before.

## What a stop does not do

- Protect is permissionless. Another keeper or a person can still protect a loan.
- A stopped keeper does not turn off a rule.
- The loans it watched have no protection from this keeper until it runs again.

## Stops on the chain

- Borrower: `revoke(permit, permitSignature)` turns that borrower's rule off. See [Borrower setup](borrower-setup.md).
- Owner: `lowerSliceCap(reserveId, 0)` turns off one stock. A cap can only be lowered, so this stop is permanent for that stock on this guard.

Source for all steps: [docs/keeper-deploy-note.md](https://github.com/degencodebeast/tutela/blob/main/docs/keeper-deploy-note.md), "Run", "One protect at a time", "Alerts", "Stop the keeper".
