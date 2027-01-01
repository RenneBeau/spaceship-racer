# Spaceship Racer indexer & HTTP API

[Game](../../README.md) · [Architecture](../../docs/ARCHITECTURE.md) · [Local setup](../../docs/DEVELOPMENT.md) · [Live health](https://spaceshipracer.colapsar.space/api/health)

The indexer reads Terra Classic blocks, records successful contract events and
serves the flight deck. It has no player signing keys. The mainnet web API
accepts GET and HEAD requests. Wallets sign transactions separately in Keplr.

```mermaid
flowchart LR
  C[Terra Classic] -->|blocks and results| I[Indexer]
  I -->|atomic commits| D[(SQLite)]
  D --> A[HTTP API]
  C -->|height-pinned queries| A
  A --> UI[Flight deck]
```

## Try it

```sh
base=https://spaceshipracer.colapsar.space/api
curl -fsS "$base/health"
curl -fsS "$base/state"
curl -fsS "$base/leaderboards?scope=cycle&group=teams&limit=10"
curl -fsS "$base/activity?view=gameplay&limit=5"
```

| GET path under `/api` | Result |
| --- | --- |
| [`/config`](https://spaceshipracer.colapsar.space/api/config) | Chain, public RPC/LCD URLs, contracts and token decimals |
| [`/health`](https://spaceshipracer.colapsar.space/api/health) | Chain freshness, index lag and keeper checks; HTTP 503 includes reasons |
| [`/state`](https://spaceshipracer.colapsar.space/api/state) · [`/presale`](https://spaceshipracer.colapsar.space/api/presale) | Race phase, cycle length, reward estimates and presale clock |
| `/leaderboards` | `scope=race` or `cycle`, `group=racers` or `teams`, `limit`, `offset`, optional `wallet` |
| `/combat` · `/races/:id` | Rocket impacts, previews and settled race results |
| `/wallet/:wallet` | Fleet, balances, membership and equipment; append `/history`, `/refunds`, `/boosts` or `/nfts` for details |
| `/clans` · `/clans/:id` · `/clans/:id/rewards` | Clan directory, active and queued rosters, historical allocations |
| [`/treasury`](https://spaceshipracer.colapsar.space/api/treasury) · `/keeper/gas` | Pool balances, liquidity status and recent gas costs |
| `/activity` | Filter by `wallet`, `contract` or `view=gameplay`; use `next` as `before` for older entries |

`/state` includes `schedule.nextLaunchAt` (Unix seconds) while the mainnet
keeper is between races. After launch it is the confirmed finish time plus
`schedule.breakSeconds`. While `schedule.awaitingFinish` is true the index
is catching up and no deadline is known. The value is null during race
processing; `schedule` itself is null for fixtures and continuous racing.
`/health` allows for this scheduled wait while still checking keeper gas.

Token amounts are integer strings in base units. Read each token's decimals
from `/config`. A leaderboard marked `preview` is provisional. The chain
settles the result; pending and refunded quantities are not lifetime boosts.

## Follow the code

- [Chain client](chain.mjs) pins queries to a block and falls back from LCD to RPC.
- [Indexer](indexer.mjs) checks block continuity and rewinds on a chain change.
- [Store](store.mjs) commits transactions and events atomically. [Boost stats](boost-stats.mjs) preserve cycle membership, including passive starts.
- [Race preview](race-preview.mjs) replays verified windows. [Leaderboards](leaderboards.mjs) aggregate pilots, clans and solo teams.
- [Cycle projections](cycle-estimate.mjs), [reward allocation](reward-allocation.mjs) and [clan history](clan-rewards.mjs) separate estimates from settled rewards.
- [Server](server.mjs) defines the routes. [Configuration](config.mjs) loads the deployment and database path.

For local development, create the isolated deployment described in the
[setup guide](../../docs/DEVELOPMENT.md), then run `npm start` from the repository
root. The default local API is `http://127.0.0.1:8787/api`. Use a separate
SQLite database for each chain and deployment.
