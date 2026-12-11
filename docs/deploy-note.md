# Deploy note: health-only mainnet server

This note is for the person who builds and runs the server image. It is checked by `scripts/scan-values.sh`
(no secret-looking values) and the Dockerfile by `scripts/check-dockerfile.sh`.

## Build

Run from the repository root:

    docker build -f backend/Dockerfile \
      --build-arg GO_IMAGE=golang:1.26.2@sha256:<digest> \
      --build-arg RUNTIME_IMAGE=gcr.io/distroless/static-debian12:nonroot@sha256:<digest> \
      -t tutela-server .

- `GO_IMAGE` is the golang image that matches `go 1.26.2` in `backend/go.mod`. `RUNTIME_IMAGE` is the distroless
  static nonroot image. Look up each digest and pass the full name with the digest.
- Neither build arg has a default. The build stops with a message unless both are full `name@sha256:<64 hex>`
  references.
- The image is a static linux/amd64 build and runs as `USER 65532:65532`. The build context is deny-all
  (`backend/Dockerfile.dockerignore`, which needs BuildKit, the default builder; the classic builder ignores it): only the Go sources and `config/tutela.mainnet.json` enter it.

## Run-time settings

The image sets `TUTELA_ROOT=/app`, `TUTELA_CONFIG=config/tutela.mainnet.json` and `TUTELA_SERVER_ADDR=0.0.0.0:8080`.
Outside a container the listen address defaults to `127.0.0.1:8080`.

Set these when you run it (never in the image, never in a file in the repository):

- `TUTELA_SERVER_RPC_URL`
- `TUTELA_API_TOKEN`
- `TUTELA_API_TOKEN_PREVIOUS` (only while the token rotates; the server accepts both)
- `TUTELA_SERVER_RPC_MAX_RPS` (optional): the most requests a second the server sends to each node. One value applies to all nodes; a list such as `10,15` is by place in `TUTELA_SERVER_RPC_URL`. The default is 8 for every node, with a burst of 4. It is never unlimited. A batch counts as one request. The guard reads, the estimate, the checks and the log index share one bucket for each node address. A bad value stops the start.

Optional settings for the log index (see "Past activity" below):

- `TUTELA_LOG_RPC_URL`: a comma-separated list of RPC addresses (spaces around an item are trimmed; an empty item stops the start), tried in order for `eth_getLogs` only, with the main node last. Each node has its own range, 15 s cool-down after a failure, chain check and start check; log lines call them `log 1`, `log 2` and `main`. One wrong, refused or hung node never blocks the next. Never used for any other read. It can carry a provider key: set it only at run time, never in a file. Unset: the main node answers log queries.
- `TUTELA_LOG_RANGE`: the widest log query in blocks. Default 10000. It must be a whole number above 0, or the server refuses to start. Each node has its own range: a node that refuses a range as too large gets a smaller one for itself only, and it grows back after good queries. A range past the node's head, a rate limit (429) and any other error never shrink it; the pass backs off and tries again.
- `TUTELA_LOG_POLL`: the wait between index passes, for example `2s`. Default 2 s on Base, 0.25 s on a fork. From 250ms to 1m.

The main node may allow only 10 blocks per `eth_getLogs`. Then the log node is needed in practice. At start the server sends one query at the configured range to each node and logs one line naming the node by role (`log` or `main`, never an address) that cannot serve it. This never stops the server. One pass makes at most 200 log queries or runs 10 s, then the next pass goes on from the cursor, so a long fill takes several passes. Each request to a node is cut at 10 s. Only a JSON-RPC answer with code -32701, or one that names a block range or a result cap, shrinks a range (once per query, after a short wait). Timeouts, HTTP failures and "limit exceeded" answers back off and leave the range alone. A node whose range such a refusal left far too small for the gap (500 queries or more) is skipped for 2 minutes, then tried again at its full range.

The page host needs the same `TUTELA_CONFIG` value, plus `TUTELA_API_URL` and the same `TUTELA_API_TOKEN` (never `TUTELA_API_TOKEN_PREVIOUS`; the page sends only the current token).
The page (Vercel) reads no file at run time: the build imports `config/tutela.json`, `config/tutela.mainnet.json` and
`docs/guard-limits.json` from the repository root, so a missing file stops `next build`. In the Vercel project, set Root
Directory to `web` and keep "Include source files outside of the Root Directory in the Build Step" on (the default).
Every page that reads the config is rendered per request, so run time decides. Set `TUTELA_CONFIG` for the build too, as a second layer.
`TUTELA_CONFIG` unset means `config/tutela.json`. Set but empty is refused. Do not create it with an empty value.
`TUTELA_START_CHECK_TIMEOUT` can only shorten the start-check limit. Leave it unset.

## Health and refusals

- `GET /livez` returns exactly `ok`, with no secret and no other data. Every other route needs `Authorization: Bearer <TUTELA_API_TOKEN>`; a missing or wrong token gets 401.
- The container health check is `/app/server -healthcheck`. It calls `/livez` and exits 0 or 1.
- The server refuses to start, and names only the failed check, for: a missing variable, a `TUTELA_CONFIG` outside the
  two allowed paths, a chain id other than 8453, an Anvil RPC node (mainnet config), a node that is not Anvil (fork config: a start that forgot `TUTELA_CONFIG` stops here), a chain that is not live (the latest block older
  than 60 s, or the head not rising by 2 blocks in 6 s), or a provider that does not answer within 30 s.
- After start, if the head does not advance for more than 60 s, the API answers 503 "Not ready" and the page says the
  chain data is not current. `/livez` stays `ok`.
- The first successful start logs one line, `start check: ...`, with the category of each check. It records which form
  `anvil_nodeInfo` returned. Read it once on the real RPC before you deploy.

## Past activity (receipts and liquidations)

Deploy the web before or with the server: the server answer has a `history` field, and an older page would show "No receipts yet" as a firm claim while the server is still reading.

Base makes a block every 0.2 s (432,000 a day). The server does not scan the chain for each page read. One background loop per process
reads the guard's Receipt logs and the spoke's LiquidationCall logs for every borrower, from the deploy block to the head, in bounded
ranges, and keeps them in memory. A loan page reads that index and makes no log query.

- Logs from the log node are hints. The background pass (never a page read) checks each one against the main node's own transaction receipt: at most 20 a pass, each cut at 5 s and the whole step at 5 s a pass, one borrower may have 200 logs waiting (2000 in all); more are not stored but keep that borrower pending and are read again once there is room, so a flood holds only its own borrowers. A log shows only after it matches. A mismatch is asked again twice more, 30 s apart, before it is dropped and logged. Only a log of that borrower holds that borrower's page in "reading". The wording is "no receipts found", never a firm "none".
- The loan answer has `history`: `complete` when the index is within 30 blocks of the MAIN node's head (a stale log node never makes it complete) in a good pass within the last 20 s on Base (10 s on a fork; never under 3 polls), and no log of that borrower waits for the main node's word, `reading` otherwise. While it is `reading`, the page says it is still reading past activity. It never says "No receipts found", and it never implies "not liquidated". A receipt or liquidation found before the fill ends still shows.
- The log node's chain id is compared with the main node's at first use and again after a failed check (a 429 does not disable it); only a different chain id disables it. A confirmed log is not deleted by a later empty re-read from the log node: it stays while the main node's receipt still holds it (rechecked every 30 s). On Base a node whose head is behind is treated as lagging: nothing is deleted. Only a fork drops logs when its head falls back.
- A log failure never takes down the health factor or the guard status. The server logs one line (no address) and retries with a growing wait, up to 30 s.
- Each query is clamped to the head of the same node that answers it. The newest 5 blocks wait for the next pass, and the last 64 blocks are read again each pass, so a reorg is seen. A fork reads to the head with no margin, polls each 0.25 s, and a head that falls back (a restarted fork) drops the old logs.
- A receipt reaches the page about 3 s after its block on Base (5 blocks plus one 2 s poll), and for a log node it is checked once against the main node, and under 0.5 s on a fork (poll 0.25 s). A loan page that is `reading` shows a "Check again" link and never refreshes itself. An open loan page reads only the guard again (`/api/guard`), once when it opens, then at most 60 times an hour while its tab is visible (120 while the reads fail, plus 24 after each transaction), and never while it is hidden. One such read is 54 node calls for a loan with one stock (55 under the trigger), so one open tab makes about 3,240 node calls an hour. The receipt page for an unknown transaction says it is still looking and refreshes every 3 s for 60 s before it says none was found.
- RPC calls, counted by tests. One index pass: 1 `eth_blockNumber` on the main node, plus 1 on the log node when there is one, plus 1 `eth_getLogs` on the answering node when the head moved (it moves 5 times a second, so every pass has one). At the 2 s poll that is 43,200 passes a day: with a log node, 43,200 block numbers and 43,200 log queries on the log node and 43,200 block numbers on the main node; without one, 86,400 block-number and log calls together on the main node (43,200 each). A fork at 0.25 s: 345,600 block numbers a day, log queries only when a block was made. Start: 1 probe per node. Fill: 1 query per 10,000 blocks (about 4 today). One page read: 0 log queries, 0 block numbers, and on the main node 1 account read, 1 protect check, 1 reserve read per stock named in a receipt or liquidation, and once per new log 1 transaction receipt (log node only). No quota was looked up.
- Memory: one entry per Receipt or LiquidationCall of all borrowers. It is small and grows with use. A restart reads again from the deploy block (about 4 queries today, 1 more for each 10000 new blocks).

## Image checks before any push

Run these three checks on the machine that builds the image. If any one fails, do not push and do not deploy.

### 1. Environment names

    docker image inspect tutela-server --format '{{json .Config.Env}}' | jq -r '.[] | split("=")[0]' | sort

The list must hold only names from this exact allowlist (a name may be missing, none may be added):

    PATH
    SSL_CERT_FILE
    TUTELA_CONFIG
    TUTELA_ROOT
    TUTELA_SERVER_ADDR

Any other name stops the deploy.

### 2. User

    docker image inspect tutela-server --format '{{json .Config.User}}'

The value must not be empty, `"root"`, `"0"` or `"0:0"`. The expected value is `"65532:65532"`.

### 3. Canary: a dummy secret must not reach the image

Put a dummy value in a `.env` file in the build context and in the build environment, build, then search the saved
image and its history for the value as plain text, as base64 and as hex. Use any dummy value, never a real one.

    CANARY="canary-$(openssl rand -hex 12)"
    printf 'TUTELA_CANARY_SECRET=%s\n' "$CANARY" > .env
    TUTELA_CANARY_SECRET="$CANARY" docker build -f backend/Dockerfile \
      --build-arg GO_IMAGE=golang:1.26.2@sha256:<digest> \
      --build-arg RUNTIME_IMAGE=gcr.io/distroless/static-debian12:nonroot@sha256:<digest> \
      --build-arg TUTELA_CANARY_SECRET="$CANARY" -t tutela-canary:check . >/dev/null
    rm -f .env

    B64=$(printf '%s' "$CANARY" | base64 | tr -d '=\n')
    HEX=$(printf '%s' "$CANARY" | od -An -tx1 | tr -d ' \n')
    WORK=$(mktemp -d)
    docker save tutela-canary:check -o "$WORK/image.tar" && mkdir "$WORK/x" && tar -xf "$WORK/image.tar" -C "$WORK/x"
    docker history --no-trunc tutela-canary:check > "$WORK/history.txt"

    for needle in "$CANARY" "$B64" "$HEX"; do
      grep -aqF -e "$needle" "$WORK/history.txt" && echo "HIT in history: $needle"
      find "$WORK/x" -type f | while read -r f; do
        { gzip -dc "$f" 2>/dev/null || cat "$f"; } | grep -aqF -e "$needle" && echo "HIT in $f"
      done
    done
    docker image rm -f tutela-canary:check; rm -rf "$WORK"

No `HIT` line may print. Any `HIT` stops the deploy. Do not paste the build output anywhere: it can hold the dummy value.
