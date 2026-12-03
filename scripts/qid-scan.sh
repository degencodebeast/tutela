#!/usr/bin/env bash
# Reads text on stdin and refuses question ids from the private notes: the letter Q, two digits and an optional letter.
# Prints each one found and exits 1; exits 0 when there is none. Public files and commit messages say the rule in words.
# Word match (-w): the word-boundary escape of git grep -E does not work on this machine.
# Allow-list: Q96 is the Uniswap fixed-point format of a square-root price (sqrtPriceX96), not a note id.
found="$(grep -Eow 'Q[0-9]{2}[a-z]?' | grep -vx 'Q96' | sort -u)"
if [ -n "$found" ]; then
  echo "qid-scan: question id in public text (say the rule in words): $(printf '%s' "$found" | tr '\n' ' ')" >&2
  exit 1
fi
exit 0
