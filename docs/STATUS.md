# Terra Classic release · updated 2027-01-01

[Open the game](https://spaceshipracer.colapsar.space/game) · [Practice](https://spaceshipracer.colapsar.space/practice) · [Release downloads](https://github.com/RenneBeau/spaceship-racer/releases/latest)

The mainnet contracts are deployed on `columbus-5`. Racing unlocks at
**2027-01-02 16:00 UTC**, at the end of the ship presale. SpaceUSD reserve
accrual starts with the first eligible checkpoint after racing begins. The
first cycle requires 100 completed races; each settlement adds one race to
the next cycle. An empty snapshot does not count.

## January 1 liquidity migration

At block **31,980,285**, the existing liquidity engine migrated to code
**11823**. [Keeper-first funding](../contracts/LIQUIDITY.md) allocates all
new matching proceeds up to the keeper's shortfall, then allocates excess
to LP. The target is 500,000 LUNC, including pending funds. The stored engine
state and 50,000 SRT inventory were preserved at migration.

## December 31 source and runtime update

The web service and keeper use Node.js 24.24.0. The dependency locks update
`ws` to 7.5.16, `better-sqlite3` to 13.2.0, `serde_json` to 1.0.157 and
`serde` to 1.0.230. The Wasm downloads are the binaries **deployed on chain**
at the verification height. A build with the updated lockfile can have different hashes.
A source dependency update does not upgrade a running smart contract.

## Deployment verification

[mainnet.json](mainnet.json) lists public contract and token addresses, the
multisig admin, the keeper and SHA-256 digests for the 15 distinct Wasm modules
used by 16 game contracts. The rewards gateway, payments and reinvestment
roles share one instance. Both NFT collections use the same code ID.

At block **31,980,296**, each contract's code ID, creator and admin were checked
against Terra Classic. Each checksum was computed from the uncompressed Wasm
bytes returned by the chain and compared to its recorded code hash. This file
is a point-in-time reference, not a runtime configuration or an audit.

| Component | Code ID | Release behavior |
| --- | ---: | --- |
| Race v0.1.2 | 11811 | Progressive cycles, clan protection and executed boost records |
| Backing rewards v0.1.1 | 11794 | Prelaunch accrual gate |
| Liquidity v0.1.1 | 11823 | Buy-only matching, keeper-first funding and batched LP deposits |

To verify the published Wasm archive, extract it and run `sha256sum -c SHA256SUMS`
inside the extracted folder. Compare the digests with `codeSha256` in the
network reference. For independent verification, query a Terra Classic LCD
at `/cosmwasm/wasm/v1/code/{code_id}`, decode its base64 `data` and hash the
bytes. Runtime contract settings may change after the release.

## Scope

- Practice is simulated. Mainnet purchases and boosts use real assets and
  require wallet signatures. The indexer is read-only; the chain settles races.
- Mainnet commander purchases use a paid request followed by a player-signed
  delivery transaction. The keeper handles races, skin jobs and liquidity work.
- Private credentials, runtime databases, transaction journals and operator
  automation are not required to review the public game source.
- Contract tests and UI simulations are not an independent security audit
  or a guarantee of payouts. See [security reporting](../SECURITY.md).
- The alpha and LocalTerra fixtures are separate test environments. Protocol
  documents include historical fixture measurements; see [development](DEVELOPMENT.md)
  for current setup and test requirements.
