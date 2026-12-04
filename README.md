# Undervisited Radar — Rank the Next Roblox Breakout

[![make.fun · u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![rank](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/Rezzrizz25/makefun-roblox-breakout-radar/rank.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![reward](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/Rezzrizz25/makefun-roblox-breakout-radar/reward.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)

A program that reads one snapshot of Roblox game records and ranks the
under-25,000-visit games most likely to reach 100,000 visits within the next
30 days, for the make.fun bounty
[Undervisited Radar: Rank the Next Roblox Breakout](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4).

## How it ranks

A logistic score fitted on the 12 public practice snapshots, combining:

- **Sustained growth, not spikes** — spike-capped recent level, log-linear
  daily growth (only with 7+ days of history), recent-vs-prior-week growth,
  and a recency penalty for one-day spikes that fade within days.
- **Staying power** — favorites/visits share and average session length.
- **Headroom** — a 30-day projection under the fitted growth rate, weighed
  against the visits still needed to reach 100k.
- **New launches** — judged on first-day level plus retention only (no
  growth history to trust), and worth far more in viral weeks than quiet
  ones.
- **Week type** — platform-wide drift and the median per-game growth ratio
  reveal whether the week is quiet, normal, viral, or dead. In a dead week
  the program outputs an empty list instead of guessing; the pick count
  follows the week too (2 / 6 / 10), because extra picks past the breakout
  count dilute the nDCG-style score.

Local dev-grade result: **12 of 13 public examples pass at the 0.4 bar**
(the sponsor example scores 1.0; the three nothing-broke-out weeks all
score 1.0 with an empty list; the one miss is a normal week at 0.31).

## Run it

Requires Node.js 22 (TypeScript runs directly, no build step).

```sh
# stdin / stdout
node main.ts < snapshot.json
# {"ranked": ["g114", ...]}

# file mode (how the grader runs it)
MAKEFUN_INPUT_DIR=/input MAKEFUN_OUTPUT_DIR=/output node main.ts
# reads /input/<id>.in, writes /output/<id>.out
```

Deterministic (same input → byte-identical output), no network, no reads
outside the snapshot, ~0.6 s per snapshot.

## Files

- `main.ts` — the whole program (features + fitted weights + week gate).
- `LICENSE` — MIT.

Built for make.fun — try it yourself: https://make.fun/r/v4m1pbv2
