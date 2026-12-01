# Tutela

A guard for USDC loans against tokenized stocks on Aave V4 on Base. When a loan falls under its trigger, anyone can call protect: the guard repays part of the loan with a flash loan, sells a capped slice of one chosen stock above a price floor, and puts the unsold stock back into the loan.

Work in progress. Terms: [GLOSSARY.md](GLOSSARY.md). Decisions: [docs/adr/](docs/adr/).
