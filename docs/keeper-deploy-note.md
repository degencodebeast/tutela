# Deploy note: the keeper

For the person who builds and runs the keeper image. The Dockerfile is checked by `scripts/check-dockerfile.sh`; the
image has not been built by the build run.

## Build

Run from the repository root:

    docker build -f backend/Dockerfile.keeper \
      --build-arg GO_IMAGE=golang:1.26.2@sha256:<digest> \
      --build-arg RUNTIME_IMAGE=gcr.io/distroless/static-debian12:nonroot@sha256:<digest> \
      -t tutela-keeper .

The two build args work as in the server note: no default, full digest references only. The image holds one program,
`/app/keeper`, runs as `USER 65532:65532`, and has no health check and no open port. The outside monitor is the check:
the keeper pings it after each healthy cycle.

## Run

`backend/keeper.compose.yml` holds the run settings: one container, `restart: unless-stopped`, read-only file system, no
capabilities. Start it with the values below in the host's environment.

| Value | Meaning |
| --- | --- |
| `TUTELA_KEEPER_RPC_URL` | Main RPC node (required). |
| `TUTELA_KEEPER_BACKUP_RPC_URL` | One backup RPC node. The keeper uses it when the main node fails. |
| `KEEPER_KEY_FILE` | Path of the signing key file inside the container. The key is never an environment value. |
| `TUTELA_KEEPER_HEARTBEAT_URL` | Outside monitor. The keeper sends a GET after each healthy cycle (at most one a minute). |
| `TUTELA_KEEPER_ALERT_URL` | The alert channel: a webhook that takes a POST of JSON `{"kind","text","borrower"}`. |
| `TUTELA_KEEPER_LOW_GAS_WEI` | Alert level for the keeper's balance. Default 0.01 ETH (10000000000000000 wei). |

The key file must be owned by uid 65532 with mode 0400. The keeper refuses to start if the mode is wider. The key is
never in an environment value, a config file, a log line or an error. The URLs can hold tokens; no log line or error
shows them.

Gas: each protect is sent with a gas limit of 5,000,000 and a fee cap of twice the base fee plus the node's suggested tip.

## One protect at a time

The keeper account has at most one protect in flight. It does not wait on a receipt: each block it reads the receipt once.
After `TUTELA_KEEPER_WAIT_BLOCKS` blocks (default 10, about 20 s on Base) without a receipt it simulates again. If the loan
still needs protection it sends the call again at the SAME nonce with both fees at least 12.5% higher; otherwise it
cancels that nonce with a zero-value transfer to itself. After 3 bumps, or when the next bump would push the total cost of the transaction (gas x fee cap) over the cost cap (`TUTELA_KEEPER_MAX_COST_WEI`,
default 300000000000000 wei, about $0.51), it raises the `protect-stuck` alert and sends nothing above the stuck transaction. At a restart, if the
account has more pending than latest transactions, it cancels each gap nonce with a higher fee and waits for them to mine
before it protects anything. With several loans under their trigger, the lowest health factor goes first.

## Alerts

- `protect-stuck`: N = 3 counted failures for one loan, with the reason. Then the keeper backs off 30 s, doubling to 10 min.
- `rpc-down`: the main and the backup node both failed 3 cycles in a row. `rpc-up` follows when they answer again.
- `low-gas`: the balance is under `TUTELA_KEEPER_LOW_GAS_WEI`.

Waits are never failures: the volume budget window, the full cooldown, a budget left under the minimum repay, and
(for 120 s) "Waiting for prices to settle". Borrower causes (guard turned off, approval removed, stock or allowance under
one minimum slice) mark the loan and raise no alert.

## Before mainnet

The mainnet shared config names no guard until the deploy step adds one. The keeper refuses to start without a guard
address. That step also adds the deployment file to the image build context.
