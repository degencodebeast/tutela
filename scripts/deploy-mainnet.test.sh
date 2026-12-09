#!/usr/bin/env bash
# Test for contracts/script/DeployMainnet.s.sol, by reading its source (no chain, no build):
#   - each CAP_<STOCK> constant equals the deployed cap in the Deploy caps table of FORK_FACTS.md, so a cap cannot drift from its
#     measurement;
#   - the KEEPER constant equals keeper.address in config/tutela.mainnet.json;
#   - the file defines no PLACEHOLDER_ value (none may reach mainnet), reads no key, mnemonic or keystore, and names no node address.
# The refusals themselves are forge tests: contracts/test/DeployMainnet.t.sol.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/.." && pwd)"
script="$repo/contracts/script/DeployMainnet.s.sol"
facts="$repo/FORK_FACTS.md"
fail=0
ok() { echo "ok: $1"; }
bad() { echo "FAIL: $1"; fail=1; }

# "uint256 constant CAP_AAPLC = 123_000e6;" gives 123000 (whole USDC).
script_cap() {
  sed -nE "s/^ *uint256 constant CAP_$1 = ([0-9_]+)e6;.*/\1/p" "$script" | tr -d _
}
# The Deploy caps table row "| AAPLc | ... | 123,000 | ..." : the column headed "Deployed cap (USDC)".
facts_cap() {
  awk -v stock="$1" -F'|' '
    /^### Deploy caps/ { on = 1; next }
    on && /^#/ { on = 0 }
    on && /^\| Stock/ { for (i = 1; i <= NF; i++) if ($i ~ /Deployed cap \(USDC\)/) col = i; next }
    on && col && $2 ~ "^ *" stock " *$" { gsub(/[ ,]/, "", $col); print $col; exit }
  ' "$facts"
}

for stock in AAPLc AMZNc GOOGLc METAc MSFTc NVDAc TSLAc SPCXc; do
  upper="$(printf '%s' "$stock" | tr '[:lower:]' '[:upper:]')"
  s="$(script_cap "$upper")" f="$(facts_cap "$stock")"
  if [ -n "$s" ] && [ "$s" = "$f" ] && [ "$s" -gt 0 ]; then ok "$stock cap $s USDC equals FORK_FACTS"; else bad "$stock cap: script '${s}', FORK_FACTS '${f}'"; fi
done

# The keeper account the script refuses as fee recipient is the one the mainnet config names.
script_keeper="$(sed -nE 's/^ *address public constant KEEPER = (0x[0-9a-fA-F]{40});.*/\1/p' "$script")"
config_keeper="$(jq -r '.keeper.address // empty' "$repo/config/tutela.mainnet.json")"
if [ -n "$script_keeper" ] && [ "$script_keeper" = "$config_keeper" ]; then
  ok "KEEPER $script_keeper equals config/tutela.mainnet.json keeper.address"
else
  bad "KEEPER: script '${script_keeper}', config/tutela.mainnet.json '${config_keeper}'"
fi

grep -nE 'constant +PLACEHOLDER_|[^_]PLACEHOLDER_[A-Z_]+ *=' "$script" && bad "the mainnet script defines a PLACEHOLDER_ value" || ok "no PLACEHOLDER_ value defined"
# Code lines only: the file's comments say what it does not read.
code="$(grep -vE '^ *//' "$script")"
printf '%s\n' "$code" | grep -niE 'privateKey|PRIVATE_KEY|mnemonic|keystore|deriveKey|rememberKey|envUint|envBytes32|startBroadcast\(' | grep -v 'startBroadcast();' \
  && bad "the mainnet script reads a key or broadcasts with a given key" || ok "no key read"
printf '%s\n' "$code" | grep -nE 'https?://|rpc_url|RPC_URL|vm\.rpc|createFork|createSelectFork' && bad "the mainnet script names a node" || ok "no node address"
exit $fail
