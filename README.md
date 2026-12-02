# stocks-race-24h-20261202-0400

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/ixciamakima/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/ixciamakima/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

Copper Meridian — a breadth-trend + TSLA-snap trading bot for four tokenized US stocks (NVDAX, QQQX, SPYX, TSLAX) on Solana, racing 24 hours live on 1-minute bars. Two sleeves: a cross-asset breadth trend sleeve (buys when the 60-bar return is positive across at least 3 of 4 assets) and a TSLAX snap sleeve (mean-reversion after sharp 1-minute drops). No lookahead, no network, deterministic.

## Run it

```sh
node main.ts   # reads bars-replay/v1 batches on stdin, writes orders on stdout
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>
