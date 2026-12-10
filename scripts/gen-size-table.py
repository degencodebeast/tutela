#!/usr/bin/env python3
"""Writes the shared size table for the keeper's size search (backend/internal/keeper/testdata/size-table.json).

The rows come from two places: the hand-written inputs in size-table-fixed.json, and a grid made here. The expected
size of every row (`send`) comes from the model below, written on its own from the rules in keeper.go: it is not read
from keeper.go or from the forge mirror, so a drift in either side shows as a different size.

The grid: every refusal kind the keeper can see x every place in the search x two scales (an odd size of 1e9 and a size
at the scale of the deployed caps). The places: the first call (at the budget left), each size the search tries, and each
of the three cut shares (alone, with the earlier cuts refused, and with the later ones passing or refused).

Usage: gen-size-table.py [--search halving|bisect]    (JSON on standard output; the default is the keeper's rule)
"""
import json
import os
import sys

SEARCH = "halving"  # the keeper's rule in this tree; scripts/keeper-mirror.test.sh and gen-size-table.test.sh use it
MAX_TRIES = 20
CUTS = (75, 70, 80)
MIN = 5_000_000
CAUSES = ["Oversell", "SaleShort"]
GUARD_OTHER = [
    "NotYourSignature", "WrongPositionManagers", "WrongPermit", "NotAStock", "BadTrigger", "BadTarget", "RuleOn",
    "RuleOff", "SignatureUsed", "HealthAboveTrigger", "StockOff", "RepayBelowMinimum", "HealthNotRaised", "NotMorpho",
    "WrongPool", "NoFeeRecipient", "FeeNotLowered", "NotThePool", "FeeAtCeiling", "WindowBudgetUsed",
    "SliceCapNotLowered", "MinTipOutOfBounds", "InCooldown", "HealthStaysUnderOne",
]
# What loan.RevertName gives for a revert that is not a guard error: "Error" (a revert string, or an arithmetic panic),
# "assert" (Panic(0x01), decoded as assert(false)), "unknown" (a selector the guard's ABI does not have), "" (no data).
OTHER = ["empty", "Error", "assert", "unknown"]
KINDS = CAUSES + GUARD_OTHER + OTHER
SCALES = {"a": 1_000_000_199, "b": 422_000_000_003}


def result_of(row, size):
    out = "pass"
    if size > row["passMax"]:
        out = row["over"]
    for a in row["at"]:
        if a["size"] == size:
            out = a["result"]
    return out


def model(row, search=None):
    """The size the keeper sends for the row (0: none), and the sizes it tried: (send, first, searched, cuts)."""
    search = search or SEARCH
    left = row.get("budgetLeft") or row["repay"]
    repay, mn = row["repay"], row["minRepay"]
    first = result_of(row, left)
    if first == "pass":
        return left, left, [], []
    if first not in CAUSES:
        return 0, left, [], []
    searched, largest = [], 0
    if search == "halving":
        size = repay // 2
        while size >= mn:
            searched.append(size)
            x = result_of(row, size)
            if x == "pass":
                largest = size
                break
            if x not in CAUSES:
                return 0, left, searched, []
            size //= 2
    else:
        refused, passing = repay, 0
        for _ in range(MAX_TRIES):
            if refused <= mn or refused - passing <= mn:
                break
            mid = max((refused + passing) // 2, mn)
            searched.append(mid)
            x = result_of(row, mid)
            if x == "pass":
                passing = mid
            elif x in CAUSES:
                refused = mid
            else:
                return 0, left, searched, []
        largest = passing
    if largest == 0:
        return 0, left, searched, []
    cands = [largest * pc // 100 for pc in CUTS]
    cands = [c for c in cands if c >= mn] or [largest]
    for c in cands:
        if result_of(row, c) == "pass":
            return c, left, searched, cands
    return 0, left, searched, cands


def row(name, repay, passMax, over, at=(), left=None, mn=MIN):
    r = {
        "name": name, "budgetLeft": left or repay, "repay": repay, "minRepay": mn, "passMax": passMax, "over": over,
        "at": [{"size": s, "result": x} for s, x in at],
    }
    r["send"] = model(r)[0]
    return r


def grid():
    rows = []
    # A subset of kinds for the pairs: a size cause, a guard error, and each way a revert can carry no guard error.
    pair_kinds = ["FeeAtCeiling", "InCooldown", "empty", "Error", "assert", "unknown"]
    for tag, repay in SCALES.items():
        for over in CAUSES:
            deep = row("", repay, repay // 40, over)
            shallow = row("", repay, repay * 3 // 10, over)
            searched = model(deep)[2]
            n = len(searched)
            places = sorted({0, 1, 2, n // 2, n - 2, n - 1} & set(range(n)))
            cands = model(shallow)[3]
            largest = cands and max(cands)
            o = "" if over == "Oversell" else "-after-saleshort"
            for k in KINDS:
                if over == "Oversell":
                    rows.append(row(f"{tag}-every-size-above-the-edge-is-{k}", repay, repay * 4 // 10, k))
                rows.append(row(f"{tag}-first-call-is-{k}{o}", repay, repay * 4 // 10, over, [(repay, k)]))
                for i in places:
                    rows.append(row(f"{tag}-search-try-{i + 1}-of-{n}-is-{k}{o}", repay, repay // 40, over, [(searched[i], k)]))
                # A refusal below a size that passed: the search must not go there.
                for s in sorted({s for s in model(shallow)[2] if result_of(shallow, s) == "pass"} | {largest}):
                    for d in (2, 4):
                        rows.append(row(f"{tag}-below-the-pass-{s // d}-is-{k}{o}", repay, repay * 3 // 10, over, [(s // d, k)]))
                for j, share in enumerate(CUTS):
                    earlier = [(cands[i], "Oversell") for i in range(j)]
                    rows.append(row(f"{tag}-cut-{share}-is-{k}-later-cuts-pass{o}", repay, repay * 3 // 10, over, earlier + [(cands[j], k)]))
                    later = [(cands[i], "Oversell") for i in range(j + 1, 3)]
                    rows.append(row(f"{tag}-cut-{share}-is-{k}-later-cuts-refused{o}", repay, repay * 3 // 10, over, earlier + [(cands[j], k)] + later))
            # Two cuts refused by kinds that are not size causes (each ordered pair), the third cut passing or refused.
            for k1 in pair_kinds:
                for k2 in pair_kinds:
                    for (x, y) in ((0, 1), (0, 2), (1, 2)):
                        z = 3 - x - y
                        at = [(cands[x], k1), (cands[y], k2)]
                        rows.append(row(f"{tag}-cuts-{CUTS[x]}-{CUTS[y]}-are-{k1}-{k2}-the-rest-pass{o}", repay, repay * 3 // 10, over, at))
                        rows.append(row(f"{tag}-cuts-{CUTS[x]}-{CUTS[y]}-are-{k1}-{k2}-the-rest-refused{o}", repay, repay * 3 // 10, over, at + [(cands[z], "Oversell")]))
    # A small repay: the minimum repay near or above half of it, at several passing edges.
    for repay in (5_000_001, 7_500_000, 9_999_999, 10_000_000, 10_000_001, 12_000_000, 15_000_000, 20_000_000, 40_000_000):
        for edge_name, edge in (("below-min", MIN - 1), ("min", MIN), ("above-min", MIN + 1), ("half", repay // 2), ("all", repay - 1)):
            for over in CAUSES:
                rows.append(row(f"small-repay-{repay}-passes-up-to-{edge_name}-{over}", repay, edge, over))
                rows.append(row(f"small-repay-{repay}-passes-up-to-{edge_name}-{over}-then-a-guard-error-at-half", repay, edge, over, [(repay // 2, "FeeAtCeiling")]))
    return rows


def main():
    global SEARCH
    args = sys.argv[1:]
    if args[:1] == ["--search"]:
        SEARCH = args[1]
    here = os.path.dirname(os.path.abspath(__file__))
    fixed = json.load(open(os.path.join(here, "../backend/internal/keeper/testdata/size-table-fixed.json")))
    rows = []
    for f in fixed["rows"]:
        r = {"name": f["name"], "budgetLeft": f.get("budgetLeft") or f["repay"], "repay": f["repay"], "minRepay": f["minRepay"],
             "passMax": f["passMax"], "over": f["over"], "at": f["at"]}
        r["send"] = model(r)[0]
        rows.append(r)
    rows += grid()
    sys.stdout.write('{\n "about": ' + json.dumps(fixed["about"]) + ',\n "rows": [\n')
    sys.stdout.write(",\n".join("  " + json.dumps(r) for r in rows))
    sys.stdout.write("\n ]\n}\n")


if __name__ == "__main__":
    main()
