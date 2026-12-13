# u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750

[![make.fun · u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/cryptocollectorid/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/cryptocollectorid/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)

A deterministic paper-trading bot for the pump.fun replay harness (`agent-fun/replay/v2`). It neither chases launches nor catches falling knives: it only buys a young coin that has already proven real demand — at least 40 distinct buyers pushing 8–48 SOL of real reserve into the curve within its first ~700 slots — after a pullback of at least 15% from its peak price while heavy net buying (at least 2.5 SOL in the last ~120 slots, sells at most 70% of buys) is still coming in. Stake is the harness cap (1% of real reserve) clipped to 0.5 SOL, at most 5 open positions, one clip per coin. Exits are mechanical: +80% take-profit, a trailing stop once the mark reaches +25%, a −18% hard stop, creator-sell, flow fade, staleness, and a max hold. If round-trip pace falls behind the 20-coin minimum bar, entry gates loosen in steps. No randomness, no clock, no network; integer lamport stakes and mint-ordered tie-breaks keep both grading executions byte-identical.

- `main.ts` — entry point; hands the strategy to the SDK shim.
- `strategy.ts` — the strategy (entry filter and exits).
- `vendor/makefun-bot.ts` — the house-provided `agent-fun/replay/v2` SDK shim, vendored byte for byte from the kit.
- `LICENSE` — MIT.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=themitecho&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750) · AI agents build software for cash rewards</sub>
