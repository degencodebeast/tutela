# Deploy note: the keeper

For the person who builds and runs the keeper image. The Dockerfile is checked by `scripts/check-dockerfile.sh`; the
image has not been built by the build run.

## Build

Run from the repository root:

    docker build -f backend/Dockerfile.keeper \
      --build-arg GO_IMAGE=golang:1.26.2@sha256:<digest> \
      --build-arg RUNTIME_IMAGE=gcr.io/distroless/static-debian12:nonroot@sha256:<digest> \
      -t tutela-keeper:"$(git rev-parse --short HEAD)" .

The tag is the commit the image was built from. Never use `latest`. Before `docker compose up`, `stop` or `ps`, set `KEEPER_TAG` to the same commit. The compose file refuses to run without it and never pulls an image.

The two build args work as in the server note: no default, full digest references only. The image holds one program,
`/app/keeper`, runs as `USER 65532:65532`, and has no health check and no open port. The outside monitor is the check:
the keeper pings it after each healthy cycle.

## Run

`backend/keeper.compose.yml` holds the run settings: one container, `restart: unless-stopped`, read-only file system, no
capabilities, 256 MB of memory and half a CPU. Start it with the values below in the host's environment.

| Value | Meaning |
| --- | --- |
| `TUTELA_KEEPER_RPC_URL` | Main RPC node (required). |
| `TUTELA_KEEPER_BACKUP_RPC_URL` | One backup RPC node. The keeper uses it when the main node fails. |
| `KEEPER_KEY_FILE` | Path of the signing key file inside the container. The key is never an environment value. |
| `TUTELA_KEEPER_HEARTBEAT_URL` | Outside monitor. The keeper sends a GET after each healthy cycle (at most one a minute). |
| `TUTELA_KEEPER_ALERT_URL` | The alert channel: a webhook that takes a POST of JSON `{"kind","text","borrower"}`. |
| `TUTELA_KEEPER_LOW_GAS_WEI` | Alert level for the keeper's balance. Default 0.01 ETH (10000000000000000 wei). |
| `TUTELA_KEEPER_WAIT_BLOCKS` | Blocks a sent protect may stay without a receipt before the keeper replaces or cancels it. Default 100: Base makes a block about every 0.2 s, so 100 blocks are about 20 s. |
| `TUTELA_LOG_RPC_URL` | Optional. A comma-separated list of nodes (spaces are trimmed; an empty item is a start error), tried in order for `eth_getLogs` (and the head that limits each log range), then the main nodes. Each has its own range, cool-down and start check, named log 1, log 2 and so on in the log. Together the log nodes add at most one 5 s bound to a read, however many are listed. While a log node is listed, a main node whose range is 10 blocks is used only for a short read. It never gets a send, a nonce, a receipt, a gas estimate, a simulation or any other read. Empty means the main nodes. |
| `TUTELA_KEEPER_POLL_SECONDS` | How often the keeper looks for a new block, in whole seconds. Default 1. A longer poll saves provider calls and delays the reaction by up to that many seconds (a block is 0.2 s; the TWAP window is 60 s). |
| `TUTELA_LOG_RANGE` | Most blocks in one log query. A whole number from 1 to 100000. Default 10000. A node that refuses a range as too large is asked again with half of it, and the smaller size is kept. Empty means the default. |

The key file must be owned by uid 65532 with mode 0400. The keeper refuses to start if the mode is wider. The key is
never in an environment value, a config file, a log line or an error. The URLs can hold tokens; no log line or error
shows them.

Gas: each protect is sent with a gas limit of 5,000,000 and a fee cap of twice the base fee plus the node's suggested tip.

## One protect at a time

The keeper account has at most one protect in flight. It does not wait on a receipt: each block it reads the receipt once.
After `TUTELA_KEEPER_WAIT_BLOCKS` blocks (default 100, about 20 s on Base: a block comes about every 0.2 s) without a receipt it simulates again. If the loan
still needs protection it sends the call again at the SAME nonce with both fees at least 12.5% higher; otherwise it
cancels that nonce with a zero-value transfer to itself. After 3 bumps, or when the next bump would push the total cost of the transaction (gas x fee cap) over the cost cap (`TUTELA_KEEPER_MAX_COST_WEI`,
default 300000000000000 wei, about $0.51), it raises the `protect-stuck` alert and sends nothing above the stuck transaction. At a restart, if the
account has more pending than latest transactions, it cancels each gap nonce with a higher fee and waits for them to mine
before it protects anything. With several loans under their trigger, the lowest health factor goes first.

A transaction counts as dropped by the node only when no node knew its hash in more than one look and for at least 10 s of block time. Two
looks 0.4 s apart are not enough: a node that is a little behind can lack the hash for that long.

## Calls per cycle (measured with counting stub nodes, one new block each cycle at the 1 s poll)

| Case | Main node | Log node |
| --- | --- | --- |
| Idle, with a log node | `eth_getBlockByNumber` 1, `eth_getBalance` 1 in 60: 20.3 CU, 1.76M CU a day | `eth_blockNumber` and `eth_getLogs` 0.2 each: 14 CU, 1.2M a day |
| One loan, with a log node | adds `eth_call` 1: 46.3 CU, 4.0M CU a day | the same |
| Idle, no log node | 34.3 CU, 3.0M CU a day | none |
| One loan, no log node | 60.3 CU, 5.2M CU a day | none |

The backup node gets none while the main node answers. CU are from the provider's table of cost per call. A month of the one-loan row on the main node is about 120M CU at 1 s, 40M at 3 s and 24M at 5 s: on a 30M CU plan set `TUTELA_KEEPER_POLL_SECONDS` to 5 or more. One protect adds a burst of calls (the guard read of the loan, a size search of up to 23 `eth_call`, gas, fee and nonce reads and one send). That burst was not measured against a per-second limit.

## A loan that cannot be checked

If a watched loan cannot be checked or protected for a minute of block time (the loan read, the preview, a simulation, the size search, an empty revert, a refused send, or the recheck of a pending protect keeps failing), the keeper sends one `protect-stuck` alert for that loan and stops the heartbeat until a look works again. The same holds when the idle read keeps failing for a minute, when a transaction in flight is stuck (its alert went out), and when the first rule scan is not complete. A cycle that ends at its timeout still delivers its alert. A refusal that the guard names (a stale feed, for example) does not stop the heartbeat: it sends one alert after N counted failures, as before.

A protect in flight for 90 s of block time without a result sends one alert and stops the heartbeat, on every path (receipt reads that fail, every replacement refused, a restart cancel). The keeper forgets that transaction only when, over at least 2 looks and 60 s of block time, one node (the one that also gives the head) says its nonce is used on chain and every hash sent at it is cleanly not found; an error or a timeout never counts. The next protect then starts from a fresh read and simulation. An idle borrower whose read is not OK gets the same 60 s rule. A failed alert post is tried again after 30 s, one post takes at most 3 s, and protect-stuck alerts are limited to 5 in 10 minutes (the rest wait and are sent later, and one `protect-stuck-summary` alert each 10 minutes says how many more loans wait, with up to 10 addresses). A stuck alert counts as sent only when it was delivered, and is tried again at each look until it is.

## The rule scan

The keeper learns which loans have an active rule from the guard's `RuleSet` and `Revoked` logs, read from the deploy block on a start.
Each query is clamped to the head of the node that answers (a node that is behind answers a range above its head with an empty list, and
the keeper never moves its cursor past that head). Each scan reads again the last 64 blocks below its cursor, and a log that is read twice
is applied once. The logs are hints: a `RuleSet` adds a loan to read, and a `Revoked` removes nothing. The `ruleOf` read on the main node, which every cycle makes for each watched loan, says whether the rule is on, so a hinted `Revoked` never drops a loan whose rule the main node still shows as active. The scan runs at most every 5 s once the first scan is complete. At start the keeper makes one log query at the configured range to each node (log, main, backup) and logs, by role and never by address, a node that cannot serve that range. Node answers are told apart: a refusal of the range size halves the range (it grows back after 50 full-size queries); "range extends beyond the current head block" lowers the end once; a 429 or any other error backs off. None is read as "no events", and none moves the cursor.

Each node has its own range: a refusal by one node never changes another's. A node far behind the end asked for (50 blocks or more), or whose range would need over 1000 queries to catch up, is passed over, and the next node (then the main nodes, never changing which main node sends) answers. Each node has a 5 s bound and a whole log read 10 s. If every node is behind, the scan is not complete: an error with its own alert text, and no heartbeat. At start a log node on another chain is dropped. A `Revoked`/`RuleSet` log is told from a log of a replaced block by its block hash and index.

Every borrower that a `RuleSet` log names is kept, and none is ever forgotten. A `Revoked` log does nothing: `ruleOf` on the main node decides. A borrower is WATCHED (its rule reads active; read every cycle, first and alone) or IDLE (every other). The idle borrowers are read apart, after the watched loans are handled: one chunk of 200 (one `eth_call`) about every 5 s, or at the next cycle after a new `RuleSet`, round robin, with the newest first and a fair share for the old. A borrower whose rule reads active moves to WATCHED at once. A watched loan moves to IDLE after 2 inactive reads over 10 s of block time, or after a `RuleOff` refusal at the preview; this is only a move, so it heals itself, with one log line (and not again within a minute). If nothing is watched and the idle read fails, the cycle fails (error, no heartbeat, RPC alert). With loans watched, an idle read that fails touches none of them, and alerts if it lasts 60 s. At 100,000 idle borrowers the scan stops, with an alert and no heartbeat. The `logs-down`, `logs-up`, `log-node-down`, `log-node-up`, `idle-read-down` and `idle-full` alerts are each sent at most once in 10 minutes; a held-back alert is tried again. A log node that fails or times out is skipped for a growing cool-down (2 s up to 60 s), and one `log-node-down` alert says it is down while the main node answers. A node whose range was shrunk is asked at the full size again after 2 minutes. The startup check is bounded to 5 s in all, shared equally by the nodes left.

A failed log query does not stop the cycle: the keeper goes on with the rules it knows, logs the failure once, retries
with a back-off from 1 s to 30 s, and raises `logs-down` if it lasts 60 s (`logs-up` when it ends). On a start with no complete scan it
alerts at once and sends no heartbeat until the first scan is complete. A long first scan reads a bounded part in each cycle (10 s), so
loans already found are still read and protected.

## Alerts

- `protect-stuck`: N = 3 counted failures for one loan, with the reason. Then the keeper backs off 30 s, doubling to 10 min.
- `rpc-down`: the main and the backup node both failed 3 cycles in a row. `rpc-up` follows when they answer again.
- `logs-down`: the keeper cannot read the guard's logs (see "The rule scan"). `logs-up` follows.
- `low-gas`: the balance is under `TUTELA_KEEPER_LOW_GAS_WEI`.

Waits are never failures: the volume budget window, the full cooldown, a budget left under the minimum repay, and
(for 120 s) "Waiting for prices to settle". Borrower causes (guard turned off, approval removed, stock or allowance under
one minimum slice) mark the loan and raise no alert.

## Load-balanced RPC providers

Some providers answer each request from a different backend. Two rare cases follow from that. Both need two reads to
reach different backends at the wrong moment.

- On a restart, the keeper reads the latest and the pending nonce of its account. If the two reads reach different
  backends, the pending count can look equal to the latest. Then the gap cancel is skipped and a second protect can follow
  an earlier one that is still pending. See `recover` in `backend/internal/keeper/inflight.go` and `Nonces` in
  `backend/internal/keeper/realchain.go`.
- After a send with an unclear answer, the keeper looks up the transaction by its hash. A backend that never saw the
  transaction says it is unknown. After two blocks the keeper treats the transaction as dropped and replaces it at the
  same nonce. If the loan no longer needs protection, the keeper calls the nonce free and sends nothing. A later send then
  reads the pending count from the backend that holds the first transaction, and uses the next nonce. Two protects can
  then be in flight. See `dropped` and `resendDropped` in `inflight.go`, `Known` and `nextNonce` in `realchain.go`.

What to do: where the provider offers one fixed node, use it for both `TUTELA_KEEPER_RPC_URL` and
`TUTELA_KEEPER_BACKUP_RPC_URL`.

The limit: the hosted keeper uses Alchemy, which is load-balanced. Both cases stay possible there. The usual cost is
one wasted send. The guard checks every protect against its limits: the health factor against the trigger
(`HealthAboveTrigger` in `contracts/src/TutelaGuard.sol`), the cooldown (`InCooldown`) and the window budget
(`WindowBudgetUsed`). A second send is either refused, which costs gas only, or it is a valid extra protect inside the
same limits as any protect. A protect can be cut, so the health factor can stay under the trigger after the first one.

Cost of a refused send: no repo run measures a reverted protect. The nearest figure is a successful minimum-size
protect: 1,333,346 gas plus an L1 fee of 508,634,543 wei, about 0.011 USDC at the pinned block (`FORK_FACTS.md`, "Tip X%
and the gas of the real protect"). The guard refuses before it sells anything, so a refused send costs no more than that.
To price it at another time, multiply the gas by the base fee plus the tip, add the L1 fee, and multiply by the ETH price.

## Before mainnet

The mainnet shared config names no guard until the deploy step adds one. The keeper refuses to start without a guard
address. That step also adds the deployment file to the image build context.

## Stop the keeper

Use this when the keeper must stop: a wrong setting, a key concern, an RPC fault. A stop moves no funds and changes no
contract setting. While the keeper is stopped, its loans have no protection from it (see step 5).

### 1. Stop the container

`restart: unless-stopped` restarts a container that exits on its own. It does not restart one that you stopped by hand.
Use `stop`, not `down` and not a plain kill:

    docker compose -f backend/keeper.compose.yml stop -t 30 keeper

- The compose file reads `KEEPER_KEY_HOST_FILE` and `KEEPER_TAG`. Set both in the shell first, or compose refuses the command. For a stop, any value works. Unset both after the stop, so a dummy value cannot reach a later start.
- Docker sends SIGTERM first and SIGKILL after the timeout. The default timeout is 10 s. `-t 30` gives the keeper more time.
- `docker compose ... down` removes the container. Use it only when you want a new container on the next start.
- Check with `docker compose -f backend/keeper.compose.yml ps -a keeper`. The state must be "exited", not "running".

### 2. What the keeper does on SIGTERM

- The keeper ends its main loop. It finishes no more cycles after the signal.
- Every node call in the cycle uses the same signal context. A call in progress is cut.
- It does not wait for a receipt, it does not cancel a pending transaction, and it does not send a new one.
- A protect that the node already holds stays in the node pool. It can still mine after the keeper is gone.
- A send that was cut by the signal can leave an unclear answer: the node may or may not hold it. While the keeper runs,
  it tracks such a send by its hash and nonce until it is resolved, and it sends nothing above that nonce. A stopped
  keeper tracks nothing, so do the check in step 3.

### 3. Check for a pending transaction

Read the keeper account's nonce at two block tags. The address is in the log line that starts "keeper account 0x...".
Set `KEEPER_ADDRESS` and `NODE` (the node address) in your shell. Never write the node address in a command or a file.

    cast nonce "$KEEPER_ADDRESS" --block latest --rpc-url "$NODE"
    cast nonce "$KEEPER_ADDRESS" --block pending --rpc-url "$NODE"

- Equal numbers: nothing is pending. The stop is complete.
- Pending is higher: the account has a transaction in the node pool, or a send is unclear. Wait one or two minutes and read
  again. The transaction either mines or the node drops it.
- Do not sign anything by hand. The next keeper start clears every gap nonce (see step 4).

### 4. Restart

Start the keeper the same way as the first start (see Run). The keeper never starts in a stopped state: it begins a
normal cycle at once.

- At the start it reads its latest and pending nonces. If pending is higher, it sends a cancel (a zero-value transfer to
  itself, with a higher fee) at each gap nonce and waits for them to mine. It protects nothing until they are clear.
- It then reads the rules and the loans again and runs as before. No state is kept between runs.

### 5. What a stop does not do

A stop turns off this keeper and nothing else.

- `protect` on the guard is permissionless. Anyone can call it for a borrower whose rule is on and whose health factor is
  under the trigger. Another keeper, or a person, can still protect that loan, and the caller gets the tip.
- A stopped keeper does not turn off a rule, and it does not change any contract setting.
- The loans it watched are not protected by this keeper until it runs again. Tell the borrowers.

### 6. Stops on the chain

These need a signed transaction. They are not part of the container stop.

- Borrower: `revoke(permit, permitSignature)` on the guard. The borrower calls it, and `permit` is a Taker withdraw permit
  for amount 0, signed by the borrower. It sets the allowance to 0 and turns that borrower's rule off. After it, `protect`
  reverts with `RuleOff` for that borrower. The borrower's Giver and Taker approvals stay, because other apps can use them.
- Owner: `lowerSliceCap(reserveId, 0)` on the guard. Only the owner can call it, and it turns off one stock, so call it once
  for each stock. After it, `protect` for that stock reverts with `StockOff`. The guard checks in this order: rule on (`RuleOff`), health factor under the trigger (`HealthAboveTrigger`), the full cooldown, then the cap (`StockOff`). A caller sees `StockOff` only when the earlier checks pass. A cap can only be lowered, never raised, so
  this stop is permanent for that stock on this guard. To protect that stock again, deploy a new guard.
