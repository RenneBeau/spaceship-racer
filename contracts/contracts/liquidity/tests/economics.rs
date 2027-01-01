//! Snapshot from columbus-5 block 31941186, 2026-12-30. Not a forecast.
use cosmwasm_std::Uint128 as U;
use racer_liquidity::pricing::{for_budget, quote, ratio, History, Pool, DAY, HOUR, SCALE};
fn units(n: u128) -> U {
    U::new(n * 1_000_000)
}
fn pool() -> Pool {
    Pool {
        lunc: U::new(462297594539),
        srt: U::new(2729768776),
        shares: U::new(230851514),
    }
}
fn sell(mut pool: Pool, qty: U) -> (Pool, U) {
    let out = ratio(pool.lunc, qty, pool.srt + qty).unwrap();
    pool.lunc -= out;
    pool.srt += qty;
    (
        pool,
        out.multiply_ratio(98u128, 100u128)
            .multiply_ratio(985u128, 1000u128),
    )
}
fn buy(pool: &mut Pool, qty: U) -> U {
    let paid = pool.cost(qty).unwrap();
    pool.lunc += paid - paid / U::new(50);
    pool.srt -= qty;
    paid
}
#[test]
fn matching_curve_and_replenishment_at_all_breakpoints() {
    let p = pool();
    let price = p.price().unwrap();
    for (percent, ppm) in [
        (1, 550000),
        (5, 575000),
        (10, 600000),
        (20, 650000),
        (30, 700000),
        (40, 750000),
        (60, 750000),
    ] {
        let amount = p.srt.multiply_ratio(percent as u128, 100u128);
        let q = quote(p, price, amount, units(100_000), 300).unwrap();
        let actual = ratio(q.matched, SCALE, amount).unwrap();
        assert!(actual.abs_diff(U::new(ppm)) <= U::new(2));
        assert_eq!(q.market + q.matched, amount);
        assert_eq!(q.swap + q.lp_lunc + q.keeper, q.total);
        assert_eq!(q.keeper, (q.total - q.swap).multiply_ratio(3u128, 100u128));
        assert!(ratio(q.lp_lunc, p.srt - q.market, p.lunc + q.swap).unwrap() >= q.market);
    }
}
#[test]
fn live_terraport_quotes_and_budget_round_trips() {
    let p = pool();
    let price = p.price().unwrap();
    for (qty, cost) in [
        (10, 1734457147),
        (100, 17938164132),
        (450, 93114490352),
        (500, 105780528547),
    ] {
        assert!(p.cost(units(qty)).unwrap().abs_diff(U::new(cost)) <= U::new(2));
    }
    for qty in [1, 10, 100, 500, 1000] {
        let q = quote(p, price, units(qty), units(500_000), 300).unwrap();
        let by_budget = for_budget(p, price, q.total, units(1000), units(500_000), 300).unwrap();
        assert!(by_budget.total <= q.total);
        assert!(by_budget.amount.abs_diff(q.amount) < U::new(5));
        assert!(q.total < p.cost(q.amount).unwrap());
        println!(
            "{} SRT: {} matched, {} market, {} micro-LUNC, {} keeper, {} micro-SRT earmarked",
            qty, q.matched, q.market, q.total, q.keeper, q.lp_srt
        );
    }
}
#[test]
fn repeated_sell_and_rebuy_with_one_or_many_orders_never_matches_the_recovery_volume() {
    for parts in [1, 2, 10, 100] {
        let mut p = pool();
        let reference = p.price().unwrap();
        for _ in 0..5 {
            let (after, proceeds) = sell(p, units(1000));
            p = after;
            let mut spent = U::zero();
            let qty = units(1000) / U::new(parts);
            for _ in 0..parts {
                // A few micro-SRT can differ due to rounding across venues.
                if let Ok(q) = quote(p, reference, qty, U::zero(), 300) {
                    assert!(q.matched < U::new(100));
                }
                spent += buy(&mut p, qty);
            }
            assert!(spent > proceeds);
        }
    }
}
#[test]
fn crossing_order_pays_the_full_recovery_leg_then_matches_only_excess() {
    let p = pool();
    let (after, _) = sell(p, units(300));
    let q = quote(after, p.price().unwrap(), units(1000), U::zero(), 300).unwrap();
    assert!(q.recovery.abs_diff(units(300)) < U::new(20));
    assert!(q.matched <= units(525));
    assert!(
        q.total
            > after.cost(q.recovery).unwrap()
                + ratio(q.amount - q.recovery, p.price().unwrap(), SCALE).unwrap()
    );
    assert!(q.keeper.is_zero());
}
#[test]
fn no_immediate_profit_from_matched_buy_then_sell_before_or_after_provision() {
    for qty in [10, 100, 500, 1000] {
        let mut p = pool();
        let q = quote(p, p.price().unwrap(), units(qty), units(500_000), 300).unwrap();
        buy(&mut p, q.market);
        assert!(sell(p, q.amount).1 < q.total);
        p.srt += ratio(q.lp_lunc, p.srt, p.lunc).unwrap();
        p.lunc += q.lp_lunc;
        assert!(sell(p, q.amount).1 < q.total);
    }
}
#[test]
fn gradual_decay_requires_complete_history_and_cannot_undershoot_average() {
    let mut h = History::new(1, units(100));
    h.observe(1 + HOUR, units(50)).unwrap();
    h.observe(1 + DAY, units(50)).unwrap();
    assert_eq!(h.reference, units(100));
    for i in 1..=24 {
        h.observe(1 + DAY + HOUR * i, units(50)).unwrap();
    }
    assert_eq!(h.reference, units(98));
    h.observe(1 + 2 * DAY + HOUR, units(120)).unwrap();
    for i in 2..=26 {
        h.observe(1 + 2 * DAY + HOUR * i, units(119)).unwrap();
    }
    assert_eq!(h.reference, units(119));
}

#[test]
fn last_match_is_persistent_but_cannot_detect_an_unobserved_external_peak() {
    let mut p = pool();
    let mut h = History::new(1, p.price().unwrap());
    let initial = quote(p, h.reference, units(10), U::zero(), 300).unwrap();
    buy(&mut p, initial.market);
    h.matched(p.price().unwrap(), 2);
    let last = h.last_match.unwrap();
    assert_eq!(last, h.reference);
    // Outside buying and then selling before the next observation leaves the
    // same information at the engine as a smaller, ordinary sale. This is a
    // deployment blocker for an engine that relies only on the last match.
    buy(&mut p, units(700));
    let peak = p.price().unwrap();
    let (after, proceeds) = sell(p, units(1000));
    let stale = quote(after, last, units(1000), U::zero(), 300).unwrap();
    assert!(stale.total < proceeds);
    h.observe(3, peak).unwrap();
    assert_eq!(h.last_match, Some(last));
    assert!(after.recovery(h.reference).unwrap() + U::new(20) >= units(1000));
    assert!(after.cost(units(1000)).unwrap() > proceeds);
}

#[test]
fn keeper_priority_never_takes_the_market_or_recovery_payment() {
    let p = pool();
    let price = p.price().unwrap();
    for market in [p, sell(p, units(300)).0] {
        for room in [U::zero(), units(1000), units(500_000)] {
            let q = quote(market, price, units(500), room, 10_000).unwrap();
            assert_eq!(q.swap, market.cost(q.market).unwrap());
            assert!(q.swap >= market.cost(q.recovery).unwrap());
            assert_eq!(q.keeper, room.min(q.total - q.swap));
            assert_eq!(q.lp_lunc, q.total - q.swap - q.keeper);
            let b = for_budget(market, price, q.total, units(1000), room, 10_000).unwrap();
            assert_eq!(b.keeper, room.min(b.total - b.swap));
            assert!(b.total <= q.total && b.amount.abs_diff(q.amount) < U::new(5));
        }
    }
}
