use cosmwasm_schema::cw_serde;
use cosmwasm_std::testing::{mock_dependencies, mock_env, mock_info};
use cosmwasm_std::{
    coin, from_json, to_json_binary, Addr, ContractResult, Reply, SubMsgResponse, SubMsgResult,
    SystemResult, Uint128 as U, WasmQuery,
};
use cw20::{BalanceResponse, Cw20ExecuteMsg, Cw20QueryMsg};
use racer_liquidity::{
    execute, instantiate,
    pricing::{ratio, Pool, Quote},
    query, reply,
    venue::{Asset, Info, PairQuery, Reserves, Trade},
    Config, ExecuteMsg, QueryMsg, Status,
};
use std::{cell::RefCell, rc::Rc};
#[cw_serde]
struct Pair {
    contract_addr: Addr,
    liquidity_token: Addr,
    asset_infos: [Info; 2],
    asset_decimals: [u8; 2],
}
#[cw_serde]
struct Sim {
    return_amount: U,
    commission_amount: U,
}
fn u(n: u128) -> U {
    U::new(n * 1_000_000)
}
fn ok(id: u64) -> Reply {
    Reply {
        id,
        result: SubMsgResult::Ok(SubMsgResponse {
            events: vec![],
            data: None,
        }),
    }
}
#[derive(Clone, Copy)]
struct Market {
    p: Pool,
    srt: U,
    lp: U,
}
fn cfg() -> Config {
    Config {
        owner: Addr::unchecked("owner"),
        keeper: Addr::unchecked("keeper"),
        pause: Addr::unchecked("pause"),
        srt: Addr::unchecked("token"),
        router: Addr::unchecked("router"),
        pair: Addr::unchecked("pair"),
        lp: Addr::unchecked("shares"),
        minimum_pool_srt: u(100),
        safety_reserve: u(1000),
        max_order: u(1000),
        daily_commitment: u(1700),
        batch_threshold: u(35000),
        keeper_target: u(500_000),
        min_top_up: u(1000),
        keeper_share_bps: 300,
    }
}
fn market() -> Market {
    Market {
        p: Pool {
            lunc: U::new(462297594539),
            srt: U::new(2729768776),
            shares: U::new(230851514),
        },
        srt: u(50000),
        lp: U::zero(),
    }
}
fn mock(deps: &mut cosmwasm_std::testing::MockQuerier, state: Rc<RefCell<Market>>) {
    deps.update_wasm(move |q| {
        let WasmQuery::Smart { contract_addr, msg } = q else {
            panic!()
        };
        let m = *state.borrow();
        let token = Info::Token {
            contract_addr: "token".into(),
        };
        let native = Info::NativeToken {
            denom: "uluna".into(),
        };
        let result = match contract_addr.as_str() {
            "pause" => to_json_binary(&game_common::pause::State {
                paused: false,
                owner: Addr::unchecked("owner"),
            }),
            "token" | "shares" => {
                let _: Cw20QueryMsg = from_json(msg).unwrap();
                to_json_binary(&BalanceResponse {
                    balance: if contract_addr == "token" {
                        m.srt
                    } else {
                        m.lp
                    },
                })
            }
            "pair" => match from_json(msg).unwrap() {
                PairQuery::Pair {} => to_json_binary(&Pair {
                    contract_addr: Addr::unchecked("pair"),
                    liquidity_token: Addr::unchecked("shares"),
                    asset_infos: [token, native],
                    asset_decimals: [6, 6],
                }),
                PairQuery::Pool {} => to_json_binary(&Reserves {
                    assets: [
                        Asset {
                            info: token,
                            amount: m.p.srt,
                        },
                        Asset {
                            info: native,
                            amount: m.p.lunc,
                        },
                    ],
                    total_share: m.p.shares,
                }),
                PairQuery::Simulation { offer_asset } => {
                    let fee = offer_asset.amount / U::new(50);
                    let net = offer_asset.amount - fee;
                    to_json_binary(&Sim {
                        return_amount: ratio(m.p.srt, net, m.p.lunc + net).unwrap(),
                        commission_amount: fee,
                    })
                }
            },
            _ => panic!(),
        };
        SystemResult::Ok(ContractResult::Ok(result.unwrap()))
    });
}
#[test]
fn buy_and_batch_verify_receipts_preserve_reserves_and_fund_keeper() {
    let mut d = mock_dependencies();
    let env = mock_env();
    let m = Rc::new(RefCell::new(market()));
    mock(&mut d.querier, m.clone());
    let owner = mock_info("owner", &[]);
    let actor = mock_info("stranger", &[]);
    let keeper = mock_info("keeper", &[]);
    instantiate(d.as_mut(), env.clone(), owner.clone(), cfg()).unwrap();
    let ask = QueryMsg::Quote { amount: u(1000) };
    assert!(query(d.as_ref(), env.clone(), ask.clone()).is_err());
    let enable = ExecuteMsg::SetPaused { paused: false };
    assert!(execute(d.as_mut(), env.clone(), actor.clone(), enable.clone()).is_err());
    execute(d.as_mut(), env.clone(), owner.clone(), enable).unwrap();
    m.borrow_mut().srt = u(2000);
    assert!(query(d.as_ref(), env.clone(), ask.clone()).is_err());
    m.borrow_mut().srt = u(50000);
    let q: Quote = from_json(query(d.as_ref(), env.clone(), ask.clone()).unwrap()).unwrap();
    let buy = ExecuteMsg::Buy {
        amount: q.amount,
        deadline: env.block.time.seconds() + 60,
    };
    assert!(execute(
        d.as_mut(),
        env.clone(),
        mock_info("pilot", &[coin(q.total.u128() - 1, "uluna")]),
        buy.clone()
    )
    .is_err());
    let r = execute(
        d.as_mut(),
        env.clone(),
        mock_info("pilot", &[coin(q.total.u128(), "uluna")]),
        buy,
    )
    .unwrap();
    let cosmwasm_std::CosmosMsg::Wasm(cosmwasm_std::WasmMsg::Execute {
        msg,
        contract_addr,
        funds,
    }) = &r.messages[0].msg
    else {
        panic!()
    };
    assert_eq!(contract_addr, "router");
    assert_eq!(*funds, [coin(q.swap.u128(), "uluna")]);
    let Trade::ExecuteSwapOperations {
        minimum_receive,
        to,
        ..
    } = from_json(msg).unwrap();
    assert_eq!(to, env.contract.address);
    assert_eq!(minimum_receive, q.market);
    assert!(execute(
        d.as_mut(),
        env.clone(),
        keeper.clone(),
        ExecuteMsg::Provide {}
    )
    .is_err());
    assert!(reply(d.as_mut(), env.clone(), ok(1)).is_err());
    d.querier.update_balance(
        env.contract.address.to_string(),
        vec![coin((q.total - q.swap).u128(), "uluna")],
    );
    {
        let mut a = m.borrow_mut();
        a.srt += q.market;
        a.p.srt -= q.market;
        a.p.lunc += q.swap;
    }
    let r = reply(d.as_mut(), env.clone(), ok(1)).unwrap();
    let cosmwasm_std::CosmosMsg::Wasm(cosmwasm_std::WasmMsg::Execute { msg, .. }) =
        &r.messages[0].msg
    else {
        panic!()
    };
    assert_eq!(
        from_json::<Cw20ExecuteMsg>(msg).unwrap(),
        Cw20ExecuteMsg::Transfer {
            recipient: "pilot".into(),
            amount: q.amount
        }
    );
    m.borrow_mut().srt -= q.amount;
    let status = |deps: cosmwasm_std::Deps| -> Status {
        from_json(query(deps, env.clone(), QueryMsg::Status {}).unwrap()).unwrap()
    };
    let s = status(d.as_ref());
    assert_eq!(s.available, u(49000) - q.committed().unwrap());
    assert_eq!(s.state.history.last_match, Some(s.spot));
    assert!(query(d.as_ref(), env.clone(), ask).is_err());
    let r = execute(d.as_mut(), env.clone(), actor.clone(), ExecuteMsg::TopUp {}).unwrap();
    assert_eq!(
        r.messages[0].msg,
        cosmwasm_std::CosmosMsg::Bank(cosmwasm_std::BankMsg::Send {
            to_address: "keeper".into(),
            amount: vec![coin(q.keeper.u128(), "uluna")]
        })
    );
    assert!(q.keeper > u(2000));
    assert!(execute(d.as_mut(), env.clone(), actor.clone(), ExecuteMsg::TopUp {}).is_err());
    d.querier.update_balance(
        env.contract.address.to_string(),
        vec![coin(q.lp_lunc.u128(), "uluna")],
    );
    assert!(execute(d.as_mut(), env.clone(), actor, ExecuteMsg::Provide {}).is_err());
    let before = m.borrow().p;
    m.borrow_mut().p.lunc *= U::new(3);
    assert!(execute(
        d.as_mut(),
        env.clone(),
        keeper.clone(),
        ExecuteMsg::Provide {}
    )
    .is_err());
    m.borrow_mut().p = before;
    let deposit = execute(d.as_mut(), env.clone(), keeper, ExecuteMsg::Provide {}).unwrap();
    assert_eq!(deposit.messages.len(), 2);
    assert!(reply(d.as_mut(), env.clone(), ok(2)).is_err());
    {
        let mut a = m.borrow_mut();
        a.srt -= ratio(q.lp_lunc, before.srt, before.lunc).unwrap();
        a.lp = ratio(q.lp_lunc, before.shares, before.lunc).unwrap();
    }
    let refund = U::new(1528);
    d.querier.update_balance(
        env.contract.address.to_string(),
        vec![coin(refund.u128(), "uluna")],
    );
    reply(d.as_mut(), env.clone(), ok(2)).unwrap();
    let s = status(d.as_ref());
    assert!(s.state.lp_srt.is_zero());
    assert_eq!(s.state.lp_lunc, refund);
    assert_eq!(s.state.supplied_lunc, q.lp_lunc - refund);
    assert!(s.state.supplied_srt >= q.market);
    assert!(s.state.keeper_lunc.is_zero());
    assert_eq!(s.state.keeper_paid, q.keeper);
}

#[test]
fn outside_trades_fail_closed_until_observer_records_peak_and_current_reserves() {
    let mut d = mock_dependencies();
    let mut env = mock_env();
    let m = Rc::new(RefCell::new(market()));
    mock(&mut d.querier, m.clone());
    let owner = mock_info("owner", &[]);
    let keeper = mock_info("keeper", &[]);
    instantiate(d.as_mut(), env.clone(), owner.clone(), cfg()).unwrap();
    execute(
        d.as_mut(),
        env.clone(),
        owner,
        ExecuteMsg::SetPaused { paused: false },
    )
    .unwrap();
    // A long idle interval at an unchanged pool requires no paid keeper heartbeat.
    env.block.time = env.block.time.plus_seconds(86400);
    assert!(query(d.as_ref(), env.clone(), QueryMsg::Quote { amount: u(10) }).is_ok());
    let start = env.block.height;
    let original = m.borrow().p;
    let higher = Pool {
        lunc: original.lunc + u(100000),
        srt: original.srt - u(400),
        ..original
    };
    let current = Pool {
        lunc: original.lunc - u(80000),
        srt: original.srt + u(600),
        ..original
    };
    m.borrow_mut().p = current;
    env.block.height += 3;
    let ask = QueryMsg::Quote { amount: u(1000) };
    assert!(query(d.as_ref(), env.clone(), ask.clone())
        .unwrap_err()
        .to_string()
        .contains("checkpoint"));
    let report = ExecuteMsg::Observe {
        previous_height: start,
        through_height: start + 2,
        pool: current,
        peak: higher.price().unwrap(),
    };
    assert!(execute(
        d.as_mut(),
        env.clone(),
        mock_info("buyer", &[]),
        report.clone()
    )
    .is_err());
    execute(d.as_mut(), env.clone(), keeper.clone(), report.clone()).unwrap();
    assert!(execute(d.as_mut(), env.clone(), keeper, report).is_err());
    assert!(query(d.as_ref(), env.clone(), ask).is_err());
    let result: Status = from_json(query(d.as_ref(), env, QueryMsg::Status {}).unwrap()).unwrap();
    assert_eq!(result.state.history.reference, higher.price().unwrap());
}

#[test]
fn funding_settings_are_owner_only_and_cannot_change_a_buyers_price() {
    let mut d = mock_dependencies();
    let env = mock_env();
    mock(&mut d.querier, Rc::new(RefCell::new(market())));
    let owner = mock_info("owner", &[]);
    instantiate(d.as_mut(), env.clone(), owner.clone(), cfg()).unwrap();
    execute(
        d.as_mut(),
        env.clone(),
        owner.clone(),
        ExecuteMsg::SetPaused { paused: false },
    )
    .unwrap();
    let settings = |bps, minimum, target| ExecuteMsg::SetFunding {
        batch_threshold: u(50000),
        keeper_target: u(target),
        min_top_up: u(minimum),
        keeper_share_bps: bps,
    };
    let ask = |deps: cosmwasm_std::Deps| -> Quote {
        from_json(query(deps, env.clone(), QueryMsg::Quote { amount: u(100) }).unwrap()).unwrap()
    };
    let original = ask(d.as_ref());
    assert!(execute(
        d.as_mut(),
        env.clone(),
        mock_info("keeper", &[]),
        settings(200, 1000, 500_000)
    )
    .is_err());
    for invalid in [
        settings(501, 1000, 500_000),
        settings(10_001, 1000, 500_000),
        settings(300, 0, 500_000),
        settings(300, 500_001, 500_000),
        settings(300, 1000, 99_999),
        settings(300, 1000, 1_000_001),
    ] {
        assert!(execute(d.as_mut(), env.clone(), owner.clone(), invalid).is_err());
    }
    for (bps, target) in [(200, 100_000), (500, 1_000_000), (300, 500_000)] {
        execute(
            d.as_mut(),
            env.clone(),
            owner.clone(),
            settings(bps, 1000, target),
        )
        .unwrap();
        let updated = ask(d.as_ref());
        assert_eq!(updated.total, original.total);
        assert_eq!(
            updated.keeper,
            (updated.total - updated.swap).multiply_ratio(bps, 10000u128)
        );
        assert_eq!(
            updated.keeper + updated.lp_lunc,
            original.total - original.swap
        );
    }
    d.querier
        .update_balance("keeper", vec![coin(u(500_000).u128(), "uluna")]);
    assert!(ask(d.as_ref()).keeper.is_zero());
}

#[test]
fn keeper_first_migration_preserves_batches_and_only_earmarks_the_unfunded_gap() {
    use racer_liquidity::{migrate, MigrateMsg, State};
    let mut d = mock_dependencies();
    let env = mock_env();
    mock(&mut d.querier, Rc::new(RefCell::new(market())));
    let owner = mock_info("owner", &[]);
    instantiate(d.as_mut(), env.clone(), owner.clone(), cfg()).unwrap();
    execute(
        d.as_mut(),
        env.clone(),
        owner,
        ExecuteMsg::SetPaused { paused: false },
    )
    .unwrap();
    let state: cw_storage_plus::Item<State> = cw_storage_plus::Item::new("state");
    let mut old = state.load(&d.storage).unwrap();
    old.keeper_lunc = u(600);
    old.keeper_paid = u(20000);
    old.lp_lunc = u(5000);
    old.lp_srt = u(30);
    old.replace_srt = u(22);
    old.committed = u(60);
    state.save(&mut d.storage, &old).unwrap();
    let quote = |deps: cosmwasm_std::Deps| -> Quote {
        from_json(query(deps, env.clone(), QueryMsg::Quote { amount: u(100) }).unwrap()).unwrap()
    };
    let original = quote(d.as_ref());
    cw2::set_contract_version(&mut d.storage, "wrong", "0.1.0").unwrap();
    assert!(migrate(d.as_mut(), env.clone(), MigrateMsg {}).is_err());
    cw2::set_contract_version(&mut d.storage, "spaceship-racer/liquidity", "0.1.0").unwrap();
    migrate(d.as_mut(), env.clone(), MigrateMsg {}).unwrap();
    assert!(migrate(d.as_mut(), env.clone(), MigrateMsg {}).is_err());
    assert_eq!(state.load(&d.storage).unwrap(), old);
    let status: Status =
        from_json(query(d.as_ref(), env.clone(), QueryMsg::Status {}).unwrap()).unwrap();
    assert_eq!(
        status.config,
        Config {
            keeper_share_bps: 10_000,
            ..cfg()
        }
    );
    let proceeds = original.total - original.swap;
    for (wallet, expected) in [
        (49_750, proceeds),
        (494_400, u(5000)),
        (499_400, U::zero()),
        (500_000, U::zero()),
        (510_000, U::zero()),
        (498_400, u(1000)),
    ] {
        d.querier
            .update_balance("keeper", vec![coin(u(wallet).u128(), "uluna")]);
        let q = quote(d.as_ref());
        assert_eq!(
            (q.total, q.swap, q.matched),
            (original.total, original.swap, original.matched)
        );
        assert_eq!(q.keeper, expected);
        assert_eq!(q.lp_lunc, proceeds - expected);
        assert_eq!(q.lp_srt.is_zero(), expected == proceeds);
    }
}

#[test]
fn zero_liquidity_buy_settles_without_replacement_debt_and_pays_only_the_keeper() {
    let mut d = mock_dependencies();
    let env = mock_env();
    let m = Rc::new(RefCell::new(market()));
    mock(&mut d.querier, m.clone());
    let owner = mock_info("owner", &[]);
    let settings = Config {
        keeper_share_bps: 10_000,
        ..cfg()
    };
    instantiate(d.as_mut(), env.clone(), owner.clone(), settings).unwrap();
    execute(
        d.as_mut(),
        env.clone(),
        owner,
        ExecuteMsg::SetPaused { paused: false },
    )
    .unwrap();
    let q: Quote =
        from_json(query(d.as_ref(), env.clone(), QueryMsg::Quote { amount: u(1000) }).unwrap())
            .unwrap();
    let proceeds = q.total - q.swap;
    assert_eq!(q.keeper, proceeds);
    assert_eq!(q.committed().unwrap(), q.matched);
    execute(
        d.as_mut(),
        env.clone(),
        mock_info("player", &[coin(q.total.u128(), "uluna")]),
        ExecuteMsg::Buy {
            amount: q.amount,
            deadline: env.block.time.seconds() + 60,
        },
    )
    .unwrap();
    {
        let mut a = m.borrow_mut();
        a.srt += q.market;
        a.p.srt -= q.market;
        a.p.lunc += q.swap;
    }
    d.querier.update_balance(
        env.contract.address.to_string(),
        vec![coin(proceeds.u128(), "uluna")],
    );
    reply(d.as_mut(), env.clone(), ok(1)).unwrap();
    m.borrow_mut().srt -= q.amount;
    let s: Status =
        from_json(query(d.as_ref(), env.clone(), QueryMsg::Status {}).unwrap()).unwrap();
    assert_eq!(s.top_up_due, proceeds);
    assert_eq!(s.state.committed, q.matched);
    assert!(s.state.replace_srt.is_zero() && s.state.lp_srt.is_zero() && s.state.lp_lunc.is_zero());
    let payout = execute(
        d.as_mut(),
        env.clone(),
        mock_info("anyone", &[]),
        ExecuteMsg::TopUp {},
    )
    .unwrap();
    assert_eq!(
        payout.messages[0].msg,
        cosmwasm_std::CosmosMsg::Bank(cosmwasm_std::BankMsg::Send {
            to_address: "keeper".into(),
            amount: vec![coin(proceeds.u128(), "uluna")]
        })
    );
    assert!(execute(
        d.as_mut(),
        env,
        mock_info("anyone", &[]),
        ExecuteMsg::TopUp {}
    )
    .is_err());
}
