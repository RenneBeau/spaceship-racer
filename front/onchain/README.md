# Flight deck

[Play](https://spaceshipracer.colapsar.space/game) · [Practice](https://spaceshipracer.colapsar.space/practice) · [Interface guide](INTERFACE.md) · [API](../../src/onchain/README.md)

![Hangar](../ui-assets/scene-hangar.webp)

| Screen | Entry points |
| --- | --- |
| Presale and fleet | [Presale clock](presale.mjs) · [Hangar and checkout](app.mjs) · [Ship estimates](ship-returns.mjs) |
| Race | [Race view](race-experience.mjs) · [Boost details](boost-info.mjs) · [Standings](competition.mjs) |
| Practice | [Simulator](practice-engine.mjs) · [Practice controls](practice.mjs) |
| Pilot and clan | [Profiles](social.mjs) · [Boost history](boost-activity.mjs) · [Recruitment](recruitment.mjs) |
| Wallet | [Keplr integration](wallet.mjs) · [Transactions](transactions.mjs) · [Swap routes](swaps.mjs) |
| Pip | [Interactive help](pilot-guide.mjs) · [English and French tour](tour-steps.mjs) |

Run `npm run build` at the repository root to generate content-hashed assets.
The [build script](../../scripts/build-onchain.mjs) shares race panel markup
with practice while keeping practice independent of wallets and blockchain RPC.
