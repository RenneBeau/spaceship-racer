[![Spaceship Racer — Terra Classic on-chain racing](docs/flight-deck.jpg)](https://spaceshipracer.colapsar.space/game)

# Spaceship Racer

[![Checks](https://github.com/RenneBeau/spaceship-racer/actions/workflows/checks.yml/badge.svg)](https://github.com/RenneBeau/spaceship-racer/actions/workflows/checks.yml)
[![Terra Classic mainnet](https://img.shields.io/badge/Terra_Classic-columbus--5-91c9ed)](docs/mainnet.json)
[![CosmWasm](https://img.shields.io/badge/contracts-CosmWasm-b5e88b)](contracts/README.md)

**[Play](https://spaceshipracer.colapsar.space/game) · [Free practice](https://spaceshipracer.colapsar.space/practice) · [Indexer & API](src/onchain/README.md) · [Smart contracts](contracts/README.md) · [Documentation](docs/README.md) · [Release files](https://github.com/RenneBeau/spaceship-racer/releases/latest)**

Build a fleet, equip commanders and race solo or with a clan on Terra Classic.
Your ships enter automatically. Every six seconds the race can end, so the
choice is yours: boost early, save SRT for repairs, or let your fleet fly.
Distance determines your chance of winning the final draw.

[Try a practice race](https://spaceshipracer.colapsar.space/practice) with Pip
and four simulated rivals. It runs in your browser without a wallet, download
or real funds. Mainnet uses real assets and Keplr signatures.

## Choose your fleet

| [Racer](https://spaceshipracer.colapsar.space/hangar) | [Tank](https://spaceshipracer.colapsar.space/hangar) | [Fighter](https://spaceshipracer.colapsar.space/hangar) |
| :---: | :---: | :---: |
| ![Racer](front/ui-assets/practice-racer1.webp) | ![Tank](front/ui-assets/practice-tank1.webp) | ![Fighter](front/ui-assets/practice-fighter1.webp) |
| Build distance with speed. | Absorb rocket hits and unlock repairs. | Fire rockets at rival fleets. |

Ship levels are permanent. Upgrades and equipment changes take effect at the
next race. Clan changes take effect next cycle. Friendly rockets cannot hit
active clanmates.

[![The launch bay overlooking Terra Classic](front/ui-assets/scene-hangar.webp)](https://spaceshipracer.colapsar.space/hangar)

## How racing works

- **Race:** use Overdrive, Afterburner, Warp, Rockets and Repair. Future drand
  rounds supply randomness. The [race engine](contracts/contracts/race/src/)
  resolves actions and refunds unused boosts.
- **Compete:** standings track distance, points and boosts. Public profiles
  show lifetime activity. The first cycle has 100 races; each new cycle adds one. The keeper
  [adjusts post-race breaks to target a seven-day cycle](contracts/RACE_PROTOCOL.md#weekly-launch-schedule)
  and runs back-to-back when expected race time fills the week.
- **Settle:** the contracts allocate SpaceUSD and SRT by cycle. Check your
  claims, upgrade ships with rewards or explore the [Treasury](https://spaceshipracer.colapsar.space/treasury).
- **Trade:** pay for ships with SpaceUSD, SRT, cLUNC, cUSTC, UST1 or LUNC.
  [Swap](https://spaceshipracer.colapsar.space/swap) and Quick Refuel compare eligible
  SRT reserve quotes with exchange routes. There is no additional game swap fee.

## Explore the source

| Start here | What you can trace |
| --- | --- |
| [Web client](front/onchain/README.md) | Practice, the flight deck, Keplr signing and transaction previews |
| [Read-only indexer](src/onchain/README.md) | Block ingestion, SQLite history, replay, standings and HTTP endpoints |
| [Contracts](contracts/README.md) | Fleet ownership, clan membership, combat, rewards and liquidity |
| [Keeper](contracts/local/keeper.mjs) | Race progression, beacon proofs, skin delivery and liquidity maintenance |
| [Documentation library](docs/README.md) | Architecture, setup, protocols, deployment addresses and checksums |

The [mainnet release](docs/STATUS.md) runs on `columbus-5`. The 15-day ship
presale ends January 2, 2027 at 16:00 UTC, when racing unlocks. The discount
falls continuously from 50% to zero. See [verified addresses](docs/mainnet.json)
and [security reporting](SECURITY.md).

## Quick start: source review and offline tests

Requirements: **Node.js 24 LTS** (24.24.0 or a newer 24.x patch) and npm. No wallet,
blockchain, secrets or Docker are needed for the following commands:

```sh
git clone https://github.com/RenneBeau/spaceship-racer.git
cd spaceship-racer
nvm install  # or install the version in .nvmrc with your Node manager
npm ci
npm test
npm run build
```

`npm test` runs the chain-independent JavaScript suites and keeper-planning
tests. `npm run build` bundles the wallet UI; it does not start a chain or deploy
contracts. Running your own interactive deployment requires the local stack below.

## Run your own local game

You need Linux or a compatible development environment, Docker with Compose,
Git, Rust/rustup and network access for dependency downloads and drand proofs.

```sh
rustup toolchain install 1.81.0 --profile minimal
rustup target add wasm32-unknown-unknown --toolchain 1.81.0
npm run local:deps
npm run local:build:dex
npm run local:build
npm run local:up
npm run local:smoke
npm run build
npm run local:stack
```

Open **http://127.0.0.1:8787**. The stack runs the indexer, race/NFT keeper and
treasury keeper in the foreground. Stop those processes with Ctrl+C; stop the
chain with `npm run local:stop`.

The smoke command deploys and exercises compiled Wasm on the isolated local
chain and writes `contracts/local/deployment.json`. It creates fixture activity
and is intended for a fresh local environment, not as a production deployment
command. Existing chain state is not automatically erased.

Local fixture wallet keys are publicly known test credentials. **Never fund
them on a real network.** Generated alpha keys remain inside Docker's test
keyring. Details: [development](docs/DEVELOPMENT.md).

## Repository map

| Path | Purpose |
| --- | --- |
| [`contracts/contracts/`](contracts/contracts/) | Fleet, races, rewards, NFTs, payments, clans and supporting CosmWasm contracts |
| [`contracts/packages/`](contracts/packages/) | Shared contract rules and integer math |
| [`contracts/local/`](contracts/local/) | Isolated testnets, Wasm builds, deployment fixtures and keepers |
| [`src/onchain/`](src/onchain/) | Read-only HTTP API, SQLite event index, history and display projections |
| [`src/alpha/`](src/alpha/) | Standalone test-asset faucet and restricted RPC/LCD gateway |
| [`front/onchain/`](front/onchain/) | Responsive wallet UI, transaction builders and hangar comparisons |
| [`tests/onchain/`](tests/onchain/) | Unit, integration and browser tests |
| [`docs/`](docs/) | Setup, architecture, status and operations guidance |

## Documentation

- [Architecture and trust boundaries](docs/ARCHITECTURE.md)
- [Development, environment and test commands](docs/DEVELOPMENT.md)
- [Private alpha hosting](docs/ALPHA.md)
- [Current status and limitations](docs/STATUS.md)
- [Race protocol](contracts/RACE_PROTOCOL.md)
- [Player features and repair](contracts/PLAYER_FEATURES.md)
- [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Third-party notices](NOTICE.md)

## License

Original game source is [ISC licensed](LICENSE), except where a component states
otherwise. In particular, the local LP-token wrapper is **GPL-3.0-only** and the
self-hosted Rajdhani fonts carry their included license. Artwork is not covered
by the source-code license; see [NOTICE.md](NOTICE.md).
