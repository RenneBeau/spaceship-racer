# CosmWasm workspace

The Rust workspace contains the on-chain Spaceship Racer game and local test
fixtures. Start with the [root README](../README.md) for installation and the
[architecture guide](../docs/ARCHITECTURE.md) for responsibilities.

```sh
cargo test --locked --manifest-path contracts/Cargo.toml --workspace
```

Deployable Wasm is built with Rust 1.81.0 by `npm run local:build`. CL8Y test
dependencies are fetched and built separately with `local:deps` and
`local:build:dex`.

## Protocol references

- [SRT liquidity matching](LIQUIDITY.md)
- [Race processing](RACE_PROTOCOL.md)
- [NFTs and marketplace](ASSET_PROTOCOL.md)
- [Payments and clans](PAYMENTS_AND_CLANS.md)
- [Skins and keeper](SKINS_AND_KEEPER.md)
- [Player features, repair and reinvestment](PLAYER_FEATURES.md)

These references include historical fixture notes. They are not a declaration
that any address or deployment on the maintainer's machine is available to a
fresh clone. Runtime manifests are generated locally and ignored by Git.

## Contract source map

| Responsibility | Crates |
| --- | --- |
| Race and randomness | [Race](contracts/race/src/) · [Randomness](contracts/randomness/src/) · [Tick verifier](contracts/beacon-verifier/src/) |
| Ships and teams | [Fleet](contracts/fleet/src/) · [Clans](contracts/clans/src/) · [Equipment](contracts/equipment/src/) |
| Collectibles | [Recruitment](contracts/recruitment/src/) · [Collection](contracts/collection/src/) · [Skins](contracts/skins/src/) · [Marketplace](contracts/marketplace/src/) |
| Funds | [Payments](contracts/payments/src/) · [Reinvestment gateway](contracts/reinvestment/src/) · [Rewards](contracts/rewards/src/) · [Treasury](contracts/treasury/src/) · [Liquidity](contracts/liquidity/src/) |
| Shared logic | [Pause controller](contracts/pause/src/) · [Game common](packages/game-common/src/) |

[Mainnet addresses and checksums](../docs/mainnet.json) · [All documentation](../docs/README.md)
