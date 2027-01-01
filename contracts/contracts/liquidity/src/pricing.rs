//! All amounts are six-decimal base units. Prices are micro-LUNC per whole SRT.
use cosmwasm_schema::cw_serde;
use cosmwasm_std::{Isqrt, StdError, StdResult, Uint128 as U, Uint256};

// Dedicated mode, not a higher percentage under the old replenishment rule.
pub const KEEPER_FIRST: u16 = 10_000;
pub const SCALE: U = U::new(1_000_000);
pub const DAY: u64 = 86400;
pub const HOUR: u64 = 3600;
pub fn error(s: &str) -> StdError {
    StdError::generic_err(s)
}
pub fn ratio(a: U, b: U, c: U) -> StdResult<U> {
    a.checked_multiply_ratio(b, c)
        .map_err(|_| error("invalid ratio"))
}
fn ceil(a: U, b: U, c: U) -> StdResult<U> {
    if c.is_zero() {
        return Err(error("invalid divisor"));
    }
    Ok(((a.full_mul(b) + Uint256::from(c - U::one())) / Uint256::from(c)).try_into()?)
}
#[cw_serde]
#[derive(Copy)]
pub struct Pool {
    pub lunc: U,
    pub srt: U,
    pub shares: U,
}
impl Pool {
    pub fn price(&self) -> StdResult<U> {
        ratio(self.lunc, SCALE, self.srt)
    }
    // Constant product with 2% input commission. The on-chain simulation is
    // authoritative: reject changed venue economics instead of underpaying.
    pub fn cost(&self, out: U) -> StdResult<U> {
        if out.is_zero() {
            return Ok(U::zero());
        }
        let net = ceil(self.lunc, out, self.srt.checked_sub(out)?)?;
        ceil(net, U::new(100), U::new(98))
    }
    pub fn recovery(&self, reference: U) -> StdResult<U> {
        if self.price()? >= reference {
            return Ok(U::zero());
        }
        let at_floor = ratio(self.lunc, SCALE, reference)?;
        Ok(self
            .srt
            .checked_sub(U::try_from(at_floor.full_mul(self.srt).isqrt())?)?)
    }
}

// Millionths rather than integer basis points to minimize size discontinuities.
fn matching(size: U, reserve: U) -> StdResult<U> {
    let x = ratio(size, SCALE, reserve)?.u128();
    Ok(U::new(match x {
        0..=10_000 => 550_000,
        10_001..=50_000 => 550_000 + (x - 10_000) * 5 / 8,
        _ => (550_000 + x / 2).min(750_000),
    }))
}
#[cw_serde]
pub struct Quote {
    pub amount: U,
    pub recovery: U,
    pub matched: U,
    pub market: U,
    pub total: U,
    pub swap: U,
    pub lp_lunc: U,
    pub lp_srt: U,
    pub keeper: U,
    pub impact_bps: u64,
}
impl Quote {
    pub fn committed(&self) -> StdResult<U> {
        Ok(self.matched.checked_add(self.lp_srt)?)
    }
}

// Charge the actual recovery trade in full. Only subsequent demand gets the
// effective rate of the matched market leg. No reserve discount on recovery.
pub fn quote(
    pool: Pool,
    reference: U,
    amount: U,
    keeper_room: U,
    keeper_share_bps: u16,
) -> StdResult<Quote> {
    let recovery = pool.recovery(reference)?;
    if amount <= recovery {
        return Err(error("market recovery only"));
    }
    let eligible = amount - recovery;
    let restored = pool.srt - recovery;
    if eligible > restored {
        return Err(error("order exceeds pool limit"));
    }
    let matched = ratio(eligible, matching(eligible, restored)?, SCALE)?;
    let market = amount - matched;
    let paid = pool.cost(recovery)?;
    let swap = pool.cost(market)?;
    let proceeds = ceil(swap.checked_sub(paid)?, matched, market - recovery)?;
    if matched.is_zero() || proceeds < ceil(matched, reference, SCALE)? {
        return Err(error("reserve below reference"));
    }
    let keeper = keeper_room.min(proceeds.multiply_ratio(keeper_share_bps, KEEPER_FIRST));
    let lp_lunc = proceeds - keeper;
    let total = swap.checked_add(proceeds)?;
    // Reserve conservatively at the pre-trade ratio. Unused SRT is released
    // only after the actual batch deposit has been measured.
    let lp_srt = ceil(lp_lunc, pool.srt, pool.lunc)?;
    if keeper_share_bps != KEEPER_FIRST {
        let replaceable = ratio(lp_lunc, pool.srt - market, pool.lunc.checked_add(swap)?)?;
        if replaceable < market - recovery {
            return Err(error("insufficient replenishment"));
        }
    }
    let impact_bps = ratio(market, U::new(10_000), pool.srt)?.u128() as u64;
    Ok(Quote {
        amount,
        recovery,
        matched,
        market,
        total,
        swap,
        lp_lunc,
        lp_srt,
        keeper,
        impact_bps,
    })
}

// For a fixed-input Swap find a protected exact-output buy. Any unspent input
// stays in the wallet. Only one venue query is needed after this local search.
pub fn for_budget(
    pool: Pool,
    reference: U,
    budget: U,
    cap: U,
    keeper_room: U,
    keeper_share_bps: u16,
) -> StdResult<Quote> {
    let mut low = pool.recovery(reference)?;
    let mut high = pool.srt.min(cap);
    if high <= low || budget <= pool.cost(low)? {
        return Err(error("below recovery price"));
    }
    while low < high {
        let mid = low + (high - low + U::one()) / U::new(2);
        let test = quote(pool, reference, mid, keeper_room, keeper_share_bps)?;
        if test.total > budget {
            high = mid - U::one();
        } else {
            low = mid;
        }
    }
    let result = quote(pool, reference, low, keeper_room, keeper_share_bps)?;
    if result.total > budget || budget - result.total > U::new(10000) {
        return Err(error("budget exceeds match limit"));
    }
    Ok(result)
}

#[cw_serde]
pub struct History {
    pub last_match: Option<U>,
    pub reference: U,
    pub last: u64,
    pub previous: U,
    pub below_since: u64,
    pub integral: Uint256,
    pub last_reduction: u64,
}
impl History {
    pub fn new(now: u64, price: U) -> Self {
        Self {
            last_match: None,
            reference: price,
            last: now,
            previous: price,
            below_since: 0,
            integral: Uint256::zero(),
            last_reduction: now,
        }
    }
    pub fn matched(&mut self, price: U, now: u64) {
        self.last_match = Some(price);
        self.raise(price, now);
    }
    pub fn raise(&mut self, price: U, now: u64) {
        self.reference = self.reference.max(price);
        self.below_since = 0;
        self.integral = Uint256::zero();
        self.previous = price;
        self.last = now;
    }
    // Only the designated observer or owner can checkpoint a decline. An
    // observation gap invalidates the interval. Quotes cannot decay the floor.
    pub fn observe(&mut self, now: u64, price: U) -> StdResult<()> {
        let elapsed = now.saturating_sub(self.last);
        if elapsed < HOUR && price <= self.reference {
            return Err(error("observation not due"));
        }
        if price >= self.reference {
            self.raise(price, now);
            return Ok(());
        }
        if self.below_since == 0 || elapsed > 2 * HOUR {
            self.below_since = now;
            self.integral = Uint256::zero();
        } else {
            self.integral = self
                .integral
                .checked_add(self.previous.full_mul(elapsed as u128))?;
            let span = now - self.below_since;
            if span >= DAY && now - self.last_reduction >= DAY {
                let avg = U::try_from(self.integral / Uint256::from(span))?;
                self.reference = ceil(self.reference, U::new(98), U::new(100))?
                    .max(avg)
                    .max(price);
                self.last_reduction = now;
                self.below_since = now;
                self.integral = Uint256::zero();
            }
        }
        self.last = now;
        self.previous = price;
        Ok(())
    }
}
