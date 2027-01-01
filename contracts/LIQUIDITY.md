# SRT liquidity matching — Terra Classic

The [mainnet engine](../docs/mainnet.json) uses code **11823**, migrated
January 1, 2027. Its initial inventory was 50,000 SRT. The maximum order,
protected reserve and minimum pair inventory are each 1,000 SRT. The daily
commitment limit is 5,000 SRT, including matching and LP reservations.

The production Swap and Quick Refuel flows charge no game swap fee. Matching is
opt-in via `liquidity_engine` in the operator manifest. No address is enabled by
default. The contract starts paused; a release build is not a funded deployment.

## Keeper-first funding (v0.1.1)

The Colapsar multisig migrated the existing engine from code 11812 with
`{}` at block 31,980,285. The migration accepts only
`spaceship-racer/liquidity` v0.1.0, sets `keeper_share_bps` to `10000`, and
preserves the engine state, owner, destination, limits and existing earmarks.
New instances also default to keeper-first. The owner can still switch back
to the legacy 0–500 bps mode via `set_funding`; intermediate rates are invalid.

For **each new matched purchase**, after paying the Terraport swap including
any recovery trade:

```
proceeds = total - swap
room     = max(0, keeper_target - keeper_wallet_balance - keeper_lunc)
keeper   = min(room, proceeds)
lp_lunc  = proceeds - keeper
```

The keeper gets first claim on **all** matched proceeds. No minimum LP amount
or replacement debt applies to a keeper-first buy. The pool can lose SRT
while funding the keeper; the minimum pool inventory, reserve safety floor,
order and daily limits continue to apply. Only the excess creates new LP
reservations. When the target is covered, all new proceeds go to LP. New gas
spending or transfer tax opens room again. Prior LP batches remain separate,
including any pre-migration replacement obligation on deposit.

The assignment occurs in the successful buy reply. Transfers use the existing
`top_up` job, not an extra payment from the buyer. A pending allocation or
remaining wallet gap below 1,000 LUNC waits until both reach the minimum.
Pending funds count once toward the target. Gross payouts remain bounded by
the live shortfall, with no daily keeper payout limit.

## Pricing and settlement

- The first reference is the SRT/LUNC reserve ratio. Each successful buy records
  the *post-swap* pool ratio in `history.last_match`, in micro-LUNC per whole SRT.
  Neither the average fill nor an unexecuted quote sets the reference. The active
  `history.reference` can be higher after observed external buys or lower after
  a sustained decline. Neither changes the last actual match.
- If the live pair differs from the last checkpoint (SRT, LUNC or LP supply),
  matching and LP provision stop. A trusted keeper or the owner checkpoints the
  new reserves and highest observed ratio since the previous checkpoint. For blocks
  with changed reserves the keeper replays ordered SRT and native transfers,
  includes intermediate SRT payouts, and requires exact closing balances.
  The contract verifies the current reserves, report freshness and checkpoint
  continuity. It cannot verify historical reports independently. Missing RPC
  heights stop the observer. An unchanged pool needs no paid heartbeat at par.
- Below the reference, recovery is the constant-product output required to restore
  that price. Ordinary DEX purchases cover this first. A crossing order buys the
  recovery portion at full cost. Only the excess is eligible for matching. The
  curve interpolates (eligible demand / restored pool SRT, matching percentage):
  (1%,55%), (5%,57.5%), (10%,60%), (20%,65%), (30%,70%), (40%,75%). It clamps
  at the ends. Reserve SRT is sold at the effective marginal-leg average, never
  below the protected reference. For this pool, commission is 2% of native input;
  the engine checks the pool simulation before sending funds. A discrepancy
  beyond rounding, stale quote, unavailable reserve, or daily cap fails closed.
- The contract requires an exact LUNC payment, fixed SRT output and a short
  deadline. It swaps to itself and measures the received balance before paying
  the sender. The wallet can route other assets to LUNC first in the same tx.
  Sales never involve the engine. A rejected simulation requires review of any
  replacement ordinary quote. Gas can outweigh matching savings on small buys.
- In v0.1.0, by default 3% of matching proceeds (not the whole purchase) is set aside
  until the keeper wallet plus pending funds reaches 500,000 LUNC. Anyone can
  trigger a payment, but only the designated keeper can receive it. The gross
  transfer must be at least 1,000 LUNC and cannot exceed either the pending
  reserve or the wallet's shortfall. No daily LUNC payout cap applies.
  `keeper_paid` tracks lifetime gross transfers. `top_up_due` is calculated by
  the contract and takes priority over market observation and LP deposits.
  Wallet tax and gas reduce the net amount; the keeper needs bootstrap gas.
  Remaining LUNC and a conservative SRT allowance are reserved for later LP
  deposits. Deposits must honor the non-recovery SRT replacement obligations
  of legacy buys, use a confirmed ratio, and mint at least 99.5% of expected LP.
  A changed ratio can defer a batch. LP belongs to the engine. Only the paused
  owner can release shares or uncommitted SRT to itself. `daily_commitment`
  counts both sold and newly reserved SRT, not just tokens sent to buyers.

## Funding settings

The keeper deposits the eligible batch once pending liquidity reaches 35,000
LUNC. The threshold is a trigger, not a maximum. An owner may initiate a smaller
batch; the price and replenishment checks still apply. The owner can change
all four settings together without migrating. Native amounts are in uluna;
keeper share is in basis points (0–500, or 10000 from v0.1.1). The keeper wallet target must be
between 100,000 and 1,000,000 LUNC inclusive. Existing earmarks are preserved.

Example **after migration** (the migration itself already selects this mode):

```json
{"set_funding":{"batch_threshold":"35000000000","min_top_up":"1000000000","keeper_target":"500000000000","keeper_share_bps":10000}}
```

## Validation and release boundary

`cargo +1.81.0 test --locked --manifest-path contracts/Cargo.toml -p racer-liquidity`
runs the pricing scenarios and mocked contract settlements. `npm test` checks
wallet routing and observer logic. Build with `cargo +1.81.0 build --locked
--manifest-path contracts/Cargo.toml --release --target wasm32-unknown-unknown
-p racer-liquidity`. The test fixture uses columbus-5 block 31941186; its
50,000 SRT inventory, caps and keeper target are test values only.

The stale-peak regression illustrates why the last price is not sufficient on
its own. Even with transfer replay, unchanged closing balances can conceal
intrablock moves. The observer is not an independent price oracle. A malicious or unavailable observer, a
sustained manipulated market, rapid liquidity changes, and delayed deposits
remain risks. No claim of arbitrage immunity is made. Before enabling, verify the live observer and its gas budget and choose
explicit reserve, per-order, daily, minimum pool, LP batching and keeper limits.
The on-chain downward adjustment requires at least a day of lower observations,
no gaps over two hours, and is bounded to 2% per day and the sampled average.

Use the Colapsar multisig as owner and admin. Fund with a CW20 transfer of SRT
only after verifying the instantiated config and status; the balance is read
on chain. No funds are pulled from private wallets or the reward pool.

After initial funding, the Colapsar multisig manages SRT reserve top-ups
manually. For each top-up, verify the engine address and available inventory,
then approve a CW20 `transfer` from the multisig's own SRT balance. The
capital treasury has no direct SRT release action. Automatic LP deposits and
keeper funding use proceeds already held by the engine.

Set `liquidity_engine` only
for a verified instance, using the same address for the keeper and indexer
manifest. Keeper jobs and UI routing are disabled without this field.

## Keeper target validation — 2026-12-30

The original v0.1.0
365,068-byte Wasm SHA-256 is
`d1ee039b6c18f10eae357bec069904a74736fac15a542def4e8067033c18aa86`.
The isolated fixture below was recreated with the 500,000 LUNC default.
Changing the share to 2%, 5%, and back to 3% preserved buyer cost. A non-owner
update and a 5.01% setting were rejected. After three 100 SRT purchases, the
engine held 29,940.812091 LUNC for LP and 926.004497 LUNC for the keeper;
neither could be paid by the keeper. The fourth purchase triggered a
1,256.033898 LUNC top-up and a 40,611.762742 LUNC LP budget. A further
1,000 SRT order triggered a second 4,784.886587 LUNC top-up the same day.
The engine sent 6,040.920485 LUNC gross in total. Both deposits passed the
replenishment and allowance checks. The simulated keeper wallet ended with
6,304.390646 LUNC after taxes and execution costs.
