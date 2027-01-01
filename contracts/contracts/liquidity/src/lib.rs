//! One-way SRT reserve matching. Fallback to the DEX is a fresh client quote,
//! never an automatic substitution for an already-approved transaction.
pub mod pricing;
pub mod venue;
use cosmwasm_schema::{cw_serde, QueryResponses};
use cosmwasm_std::{
    coin, entry_point, to_json_binary, Addr, BankMsg, Binary, Deps, DepsMut, Env, MessageInfo,
    Reply, Response, StdResult, SubMsg, Uint128 as U, WasmMsg,
};
use cw20::{Cw20ExecuteMsg, Expiration};
use cw_storage_plus::Item;
use game_common::{cl8y::balance, pause};
use pricing::{error, ratio, History, Pool, Quote, DAY, HOUR, KEEPER_FIRST};
use venue::DENOM;

#[cw_serde]
pub struct Config {
    pub owner: Addr,
    pub keeper: Addr,
    pub pause: Addr,
    pub srt: Addr,
    pub router: Addr,
    pub pair: Addr,
    pub lp: Addr,
    pub minimum_pool_srt: U,
    pub safety_reserve: U,
    pub max_order: U,
    pub daily_commitment: U,
    #[serde(default = "default_batch")]
    pub batch_threshold: U,
    #[serde(default = "default_target")]
    pub keeper_target: U,
    #[serde(default = "default_top_up")]
    pub min_top_up: U,
    #[serde(default = "default_share")]
    pub keeper_share_bps: u16,
}
fn default_batch() -> U {
    U::new(35_000_000_000)
}
fn default_target() -> U {
    U::new(500_000_000_000)
}
fn default_top_up() -> U {
    U::new(1_000_000_000)
}
fn default_share() -> u16 {
    KEEPER_FIRST
}
impl Config {
    fn validate_funding(&self) -> StdResult<()> {
        if !(100_000_000_000..=1_000_000_000_000).contains(&self.keeper_target.u128())
            || self.batch_threshold.is_zero()
            || self.min_top_up.is_zero()
            || self.min_top_up > self.keeper_target
            || (self.keeper_share_bps > 500 && self.keeper_share_bps != KEEPER_FIRST)
        {
            return Err(error("invalid funding settings"));
        }
        Ok(())
    }
    fn top_up(&self, pending: U, balance: U) -> U {
        let payable = pending.min(self.keeper_target.saturating_sub(balance));
        if payable >= self.min_top_up {
            payable
        } else {
            U::zero()
        }
    }
}
#[cw_serde]
pub struct State {
    pub paused: bool,
    pub history: History,
    pub checkpoint: Pool,
    pub checkpoint_height: u64,
    pub lp_lunc: U,
    pub lp_srt: U,
    pub replace_srt: U,
    pub keeper_lunc: U,
    pub day_start: u64,
    pub committed: U,
    /// Lifetime gross transfers, independent of the daily SRT commitment window.
    pub keeper_paid: U,
    pub matched: U,
    pub supplied_lunc: U,
    pub supplied_srt: U,
}
#[cw_serde]
pub struct Status {
    pub config: Config,
    pub state: State,
    pub available: U,
    pub shares: U,
    pub spot: U,
    pub pool: Pool,
    pub keeper_balance: U,
    pub top_up_due: U,
}
#[cw_serde]
pub enum ExecuteMsg {
    SetPaused {
        paused: bool,
    },
    Observe {
        previous_height: u64,
        through_height: u64,
        pool: Pool,
        peak: U,
    },
    SetFunding {
        batch_threshold: U,
        keeper_target: U,
        min_top_up: U,
        keeper_share_bps: u16,
    },
    Provide {},
    TopUp {},
    Buy {
        amount: U,
        deadline: u64,
    },
    Release {
        free_srt: U,
        shares: U,
    },
}
#[cw_serde]
#[derive(QueryResponses)]
pub enum QueryMsg {
    #[returns(Status)]
    Status {},
    #[returns(Quote)]
    Quote { amount: U },
    #[returns(Quote)]
    Budget { lunc: U },
}
#[cw_serde]
enum Pending {
    Buy {
        buyer: Addr,
        before: U,
        quote: Quote,
    },
    Provide {
        before_lp: U,
        before_lunc: U,
        before_srt: U,
        min_lp: U,
        minimum_srt: U,
        lunc: U,
        allowance: U,
    },
}
const CONFIG: Item<Config> = Item::new("config");
const STATE: Item<State> = Item::new("state");
const PENDING: Item<Pending> = Item::new("pending");
const BUY: u64 = 1;
const PROVIDE: u64 = 2;
fn cw20(token: &Addr, msg: Cw20ExecuteMsg) -> StdResult<WasmMsg> {
    Ok(WasmMsg::Execute {
        contract_addr: token.to_string(),
        msg: to_json_binary(&msg)?,
        funds: vec![],
    })
}
fn transfer(token: &Addr, to: &Addr, amount: U) -> StdResult<WasmMsg> {
    cw20(
        token,
        Cw20ExecuteMsg::Transfer {
            recipient: to.to_string(),
            amount,
        },
    )
}
fn lunc(deps: Deps, addr: &Addr) -> StdResult<U> {
    Ok(deps.querier.query_balance(addr, DENOM)?.amount)
}
fn day(mut state: State, now: u64) -> State {
    if now.saturating_sub(state.day_start) >= DAY {
        state.day_start = now;
        state.committed = U::zero();
    }
    state
}
fn running(deps: Deps, cfg: &Config, state: &State) -> StdResult<()> {
    if state.paused {
        return Err(error("matching paused"));
    }
    let control: pause::State = deps
        .querier
        .query_wasm_smart(&cfg.pause, &pause::QueryMsg::State {})?;
    if control.paused || control.owner != cfg.owner {
        return Err(error("game paused or owner changed"));
    }
    Ok(())
}
const CONTRACT_NAME: &str = "spaceship-racer/liquidity";

#[cw_serde]
pub struct MigrateMsg {}

// Wasmd authorizes the contract admin. Change only the funding policy; all
// existing balances, LP reservations, limits and observation history survive.
#[entry_point]
pub fn migrate(deps: DepsMut, _env: Env, _msg: MigrateMsg) -> StdResult<Response> {
    let previous = cw2::get_contract_version(deps.storage)?;
    if previous.contract != CONTRACT_NAME || previous.version != "0.1.0" {
        return Err(error("unsupported liquidity migration"));
    }
    if PENDING.may_load(deps.storage)?.is_some() {
        return Err(error("operation in progress"));
    }
    STATE.load(deps.storage)?;
    let mut cfg = CONFIG.load(deps.storage)?;
    cfg.keeper_share_bps = KEEPER_FIRST;
    cfg.validate_funding()?;
    CONFIG.save(deps.storage, &cfg)?;
    cw2::set_contract_version(deps.storage, CONTRACT_NAME, env!("CARGO_PKG_VERSION"))?;
    Ok(Response::new()
        .add_attribute("action", "migrate_keeper_first")
        .add_attribute("keeper_share_bps", KEEPER_FIRST.to_string()))
}

#[entry_point]
pub fn instantiate(deps: DepsMut, env: Env, info: MessageInfo, cfg: Config) -> StdResult<Response> {
    if !info.funds.is_empty()
        || cfg.owner == cfg.keeper
        || cfg.srt == cfg.lp
        || cfg.minimum_pool_srt.is_zero()
        || cfg.max_order.is_zero()
        || cfg.daily_commitment.is_zero()
    {
        return Err(error("invalid liquidity configuration"));
    }
    cfg.validate_funding()?;
    for a in [
        &cfg.owner,
        &cfg.keeper,
        &cfg.pause,
        &cfg.srt,
        &cfg.router,
        &cfg.pair,
        &cfg.lp,
    ] {
        deps.api.addr_validate(a.as_str())?;
    }
    venue::verify(deps.as_ref(), &cfg)?;
    let checkpoint = venue::pool(deps.as_ref(), &cfg)?;
    let price = checkpoint.price()?;
    if price.is_zero() {
        return Err(error("zero reference"));
    }
    let now = env.block.time.seconds();
    let z = U::zero();
    CONFIG.save(deps.storage, &cfg)?;
    STATE.save(
        deps.storage,
        &State {
            paused: true,
            history: History::new(now, price),
            checkpoint,
            checkpoint_height: env.block.height,
            day_start: now,
            committed: z,
            keeper_paid: z,
            matched: z,
            lp_lunc: z,
            lp_srt: z,
            replace_srt: z,
            keeper_lunc: z,
            supplied_lunc: z,
            supplied_srt: z,
        },
    )?;
    cw2::set_contract_version(deps.storage, CONTRACT_NAME, env!("CARGO_PKG_VERSION"))?;
    Ok(Response::new().add_attribute("action", "instantiate_liquidity_paused"))
}
fn available(deps: Deps, env: &Env, cfg: &Config, state: &State) -> StdResult<U> {
    Ok(balance(deps, &cfg.srt, &env.contract.address)?
        .saturating_sub(state.lp_srt)
        .saturating_sub(cfg.safety_reserve))
}
fn plan(
    deps: Deps,
    env: &Env,
    cfg: &Config,
    s: &State,
    input: U,
    budget: bool,
) -> StdResult<Quote> {
    running(deps, cfg, s)?;
    let now = env.block.time.seconds();
    if s.history.below_since != 0 && now.saturating_sub(s.history.last) > 2 * HOUR {
        return Err(error("stale observation"));
    }
    let pool = venue::pool(deps, cfg)?;
    if pool != s.checkpoint {
        return Err(error("outside trade requires checkpoint"));
    }
    let room = cfg
        .keeper_target
        .saturating_sub(lunc(deps, &cfg.keeper)?)
        .saturating_sub(s.keeper_lunc);
    let q = if budget {
        pricing::for_budget(
            pool,
            s.history.reference,
            input,
            cfg.max_order,
            room,
            cfg.keeper_share_bps,
        )?
    } else {
        pricing::quote(pool, s.history.reference, input, room, cfg.keeper_share_bps)?
    };
    if q.amount > cfg.max_order
        || q.committed()? > available(deps, env, cfg, s)?
        || q.committed()? > cfg.daily_commitment.saturating_sub(s.committed)
    {
        return Err(error("matching capacity exceeded"));
    }
    if pool.srt.checked_sub(q.market)? < cfg.minimum_pool_srt {
        return Err(error("minimum pool inventory"));
    }
    if cfg.keeper_share_bps != KEEPER_FIRST {
        let expected = ratio(
            s.lp_lunc.checked_add(q.lp_lunc)?,
            pool.srt - q.market,
            pool.lunc.checked_add(q.swap)?,
        )?;
        if expected < s.replace_srt.checked_add(q.market - q.recovery)? {
            return Err(error("deposit existing batch before matching"));
        }
    }
    venue::check_output(deps, cfg, q.swap, q.market)?;
    Ok(q)
}
#[entry_point]
pub fn query(deps: Deps, env: Env, msg: QueryMsg) -> StdResult<Binary> {
    let cfg = CONFIG.load(deps.storage)?;
    let state = day(STATE.load(deps.storage)?, env.block.time.seconds());
    match msg {
        QueryMsg::Status {} => {
            let pool = venue::pool(deps, &cfg)?;
            let keeper_balance = lunc(deps, &cfg.keeper)?;
            to_json_binary(&Status {
                available: available(deps, &env, &cfg, &state)?,
                shares: balance(deps, &cfg.lp, &env.contract.address)?,
                spot: pool.price()?,
                pool,
                keeper_balance,
                top_up_due: cfg.top_up(state.keeper_lunc, keeper_balance),
                config: cfg,
                state,
            })
        }
        QueryMsg::Quote { amount } => {
            to_json_binary(&plan(deps, &env, &cfg, &state, amount, false)?)
        }
        QueryMsg::Budget { lunc } => to_json_binary(&plan(deps, &env, &cfg, &state, lunc, true)?),
    }
}
#[entry_point]
pub fn execute(deps: DepsMut, env: Env, info: MessageInfo, msg: ExecuteMsg) -> StdResult<Response> {
    if PENDING.may_load(deps.storage)?.is_some() {
        return Err(error("operation in progress"));
    }
    if !matches!(msg, ExecuteMsg::Buy { .. }) && !info.funds.is_empty() {
        return Err(error("unexpected funds"));
    }
    let cfg = CONFIG.load(deps.storage)?;
    let now = env.block.time.seconds();
    let mut s = day(STATE.load(deps.storage)?, now);
    let contract = &env.contract.address;
    let mut r = Response::new();
    match msg {
        ExecuteMsg::SetPaused { paused } => {
            if info.sender != cfg.owner {
                return Err(error("owner only"));
            }
            if !paused {
                venue::verify(deps.as_ref(), &cfg)?;
                s.checkpoint = venue::pool(deps.as_ref(), &cfg)?;
                s.checkpoint_height = env.block.height;
                s.history.raise(s.checkpoint.price()?, now);
            }
            s.paused = paused;
            r = r.add_attribute("action", "set_liquidity_pause");
        }
        ExecuteMsg::SetFunding {
            batch_threshold,
            keeper_target,
            min_top_up,
            keeper_share_bps,
        } => {
            if info.sender != cfg.owner {
                return Err(error("owner only"));
            }
            let updated = Config {
                batch_threshold,
                keeper_target,
                min_top_up,
                keeper_share_bps,
                ..cfg
            };
            updated.validate_funding()?;
            CONFIG.save(deps.storage, &updated)?;
            r = r
                .add_attribute("action", "set_liquidity_funding")
                .add_attribute("batch_threshold", batch_threshold)
                .add_attribute("keeper_target", keeper_target)
                .add_attribute("min_top_up", min_top_up)
                .add_attribute("keeper_share_bps", keeper_share_bps.to_string());
        }
        ExecuteMsg::Release { free_srt, shares } => {
            if info.sender != cfg.owner || !s.paused {
                return Err(error("paused owner only"));
            }
            if free_srt > balance(deps.as_ref(), &cfg.srt, contract)?.checked_sub(s.lp_srt)? {
                return Err(error("SRT earmarked for liquidity"));
            }
            if !free_srt.is_zero() {
                r = r.add_message(transfer(&cfg.srt, &cfg.owner, free_srt)?)
            }
            if !shares.is_zero() {
                r = r.add_message(transfer(&cfg.lp, &cfg.owner, shares)?)
            }
            r = r.add_attribute("action", "release_to_owner");
        }
        ExecuteMsg::Observe {
            previous_height,
            through_height,
            pool,
            peak,
        } => {
            if info.sender != cfg.keeper && info.sender != cfg.owner {
                return Err(error("observer only"));
            }
            // Every non-engine pool change invalidates matching until the observer
            // checks the intervening closed blocks. A stale report cannot roll
            // back a newer match, substitute reserves or lower the reference.
            if previous_height != s.checkpoint_height
                || through_height <= previous_height
                || through_height >= env.block.height
                || env.block.height - through_height > 5
                || pool != venue::pool(deps.as_ref(), &cfg)?
                || peak < pool.price()?
            {
                return Err(error("stale pool observation"));
            }
            let price = pool.price()?;
            if peak > s.history.reference
                || (peak == s.history.reference && s.history.below_since != 0)
            {
                s.history.raise(peak, now);
            } else if now.saturating_sub(s.history.last) >= HOUR {
                s.history.observe(now, price)?;
            } else if s.checkpoint == pool {
                return Err(error("observation not due"));
            }
            s.checkpoint = pool;
            s.checkpoint_height = through_height;
            r = r
                .add_attribute("action", "observe_pair")
                .add_attribute("peak", peak);
        }
        ExecuteMsg::Buy { amount, deadline } => {
            if deadline < now || deadline > now + 120 {
                return Err(error("invalid deadline"));
            }
            let q = plan(deps.as_ref(), &env, &cfg, &s, amount, false)?;
            if info.funds != [coin(q.total.u128(), DENOM)] {
                return Err(error("quote changed; refresh"));
            }
            let before = balance(deps.as_ref(), &cfg.srt, contract)?;
            r = r.add_submessage(SubMsg::reply_on_success(
                venue::swap(&cfg, contract.clone(), q.swap, q.market, deadline)?,
                BUY,
            ));
            PENDING.save(
                deps.storage,
                &Pending::Buy {
                    buyer: info.sender,
                    before,
                    quote: q,
                },
            )?;
        }
        ExecuteMsg::TopUp {} => {
            running(deps.as_ref(), &cfg, &s)?;
            let pay = cfg.top_up(s.keeper_lunc, lunc(deps.as_ref(), &cfg.keeper)?);
            if pay.is_zero() {
                return Err(error("keeper funded or below minimum top-up"));
            }
            s.keeper_lunc -= pay;
            s.keeper_paid = s.keeper_paid.checked_add(pay)?;
            r = r
                .add_message(BankMsg::Send {
                    to_address: cfg.keeper.to_string(),
                    amount: vec![coin(pay.u128(), DENOM)],
                })
                .add_attribute("action", "fund_keeper")
                .add_attribute("uluna", pay);
        }
        ExecuteMsg::Provide {} => {
            running(deps.as_ref(), &cfg, &s)?;
            if info.sender != cfg.keeper && info.sender != cfg.owner {
                return Err(error("operator only"));
            }
            if s.lp_lunc < cfg.batch_threshold && info.sender != cfg.owner {
                return Err(error("batch too small"));
            }
            let pool = venue::pool(deps.as_ref(), &cfg)?;
            let price = pool.price()?;
            if pool != s.checkpoint
                || (s.history.below_since != 0 && now.saturating_sub(s.history.last) > 2 * HOUR)
                || price.abs_diff(s.history.reference) > s.history.reference / U::new(50)
            {
                return Err(error("unconfirmed deposit price"));
            }
            let native = s.lp_lunc.min(ratio(s.lp_srt, pool.lunc, pool.srt)?);
            let allowance = ratio(native, pool.srt, pool.lunc)?;
            let min_lp = ratio(
                ratio(allowance, pool.shares, pool.srt)?,
                U::new(995),
                U::new(1000),
            )?;
            if allowance < s.replace_srt || min_lp.is_zero() {
                return Err(error("wait for replenishment"));
            }
            let before_lunc = lunc(deps.as_ref(), contract)?;
            let before_lp = balance(deps.as_ref(), &cfg.lp, contract)?;
            let before_srt = balance(deps.as_ref(), &cfg.srt, contract)?;
            PENDING.save(
                deps.storage,
                &Pending::Provide {
                    before_lp,
                    before_lunc,
                    before_srt,
                    min_lp,
                    minimum_srt: s.replace_srt,
                    lunc: native,
                    allowance,
                },
            )?;
            r = r
                .add_message(cw20(
                    &cfg.srt,
                    Cw20ExecuteMsg::IncreaseAllowance {
                        spender: cfg.pair.to_string(),
                        amount: allowance,
                        expires: Some(Expiration::AtHeight(env.block.height + 1)),
                    },
                )?)
                .add_submessage(SubMsg::reply_on_success(
                    venue::deposit(&cfg, contract.clone(), native, allowance, now + 60)?,
                    PROVIDE,
                ));
        }
    }
    STATE.save(deps.storage, &s)?;
    Ok(r)
}
#[entry_point]
pub fn reply(deps: DepsMut, env: Env, result: Reply) -> StdResult<Response> {
    if result.result.is_err() {
        return Err(error("venue failed"));
    }
    let cfg = CONFIG.load(deps.storage)?;
    let mut s = STATE.load(deps.storage)?;
    let contract = &env.contract.address;
    let actual = balance(deps.as_ref(), &cfg.srt, contract)?;
    let mut r = Response::new();
    match (result.id, PENDING.load(deps.storage)?) {
        (
            BUY,
            Pending::Buy {
                buyer,
                before,
                quote: q,
            },
        ) => {
            let received = actual.checked_sub(before)?;
            if received < q.market {
                return Err(error("market shortfall"));
            }
            let pool = venue::pool(deps.as_ref(), &cfg)?;
            let price = pool.price()?;
            if price < s.history.reference {
                return Err(error("recovery incomplete"));
            }
            s.history.matched(price, env.block.time.seconds());
            s.checkpoint = pool;
            s.checkpoint_height = env.block.height;
            s.committed = s.committed.checked_add(q.committed()?)?;
            s.matched = s.matched.checked_add(q.matched)?;
            s.lp_lunc = s.lp_lunc.checked_add(q.lp_lunc)?;
            s.lp_srt = s.lp_srt.checked_add(q.lp_srt)?;
            // Keeper-first buys incur no replacement debt, even on a split
            // order. A pre-migration batch retains its own deposit minimum.
            if cfg.keeper_share_bps != KEEPER_FIRST {
                s.replace_srt = s.replace_srt.checked_add(received - q.recovery)?;
                if ratio(s.lp_lunc, pool.srt, pool.lunc)? < s.replace_srt {
                    return Err(error("insufficient batch coverage"));
                }
            }
            s.keeper_lunc = s.keeper_lunc.checked_add(q.keeper)?;
            if actual.checked_sub(q.amount)? < s.lp_srt.checked_add(cfg.safety_reserve)? {
                return Err(error("insufficient batch coverage"));
            }
            r = r
                .add_message(transfer(&cfg.srt, &buyer, q.amount)?)
                .add_attribute("action", "match_buy")
                .add_attribute("matched_srt", q.matched)
                .add_attribute("keeper_uluna", q.keeper)
                .add_attribute("lp_uluna", q.lp_lunc)
                .add_attribute("recovery_srt", q.recovery)
                .add_attribute("buyer", buyer);
        }
        (
            PROVIDE,
            Pending::Provide {
                before_lp,
                before_lunc,
                before_srt,
                min_lp,
                minimum_srt,
                lunc: offered,
                allowance,
            },
        ) => {
            let minted = balance(deps.as_ref(), &cfg.lp, contract)?.checked_sub(before_lp)?;
            // Terraport refunds rounding dust. Count the measured net debit,
            // including any tax on the refund, and roll the rest into the next batch.
            let spent = before_lunc.checked_sub(lunc(deps.as_ref(), contract)?)?;
            if spent.is_zero() || spent > offered {
                return Err(error("unexpected deposit debit"));
            }
            let used = before_srt.checked_sub(actual)?;
            if minted < min_lp || used < minimum_srt || used > allowance {
                return Err(error("insufficient LP or SRT contribution"));
            }
            if used < allowance {
                r = r.add_message(cw20(
                    &cfg.srt,
                    Cw20ExecuteMsg::DecreaseAllowance {
                        spender: cfg.pair.to_string(),
                        amount: allowance - used,
                        expires: None,
                    },
                )?);
            }
            s.checkpoint = venue::pool(deps.as_ref(), &cfg)?;
            s.checkpoint_height = env.block.height;
            s.lp_lunc = s.lp_lunc.checked_sub(spent)?;
            s.lp_srt = U::zero();
            s.replace_srt = U::zero();
            s.supplied_lunc = s.supplied_lunc.checked_add(spent)?;
            s.supplied_srt = s.supplied_srt.checked_add(used)?;
            r = r
                .add_attribute("action", "provide_liquidity")
                .add_attribute("lp_minted", minted)
                .add_attribute("srt", used)
                .add_attribute("uluna", spent);
        }
        _ => return Err(error("unexpected reply")),
    }
    if lunc(deps.as_ref(), contract)? < s.lp_lunc.checked_add(s.keeper_lunc)? {
        return Err(error("native accounting shortfall"));
    }
    PENDING.remove(deps.storage);
    STATE.save(deps.storage, &s)?;
    Ok(r)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_small_payouts_or_daily_keeper_limit_and_no_spending_lp_funds() {
        use cosmwasm_std::testing::{mock_dependencies, mock_env, mock_info};
        use cosmwasm_std::{ContractResult, SystemResult};
        let mut d = mock_dependencies();
        let env = mock_env();
        let actor = mock_info("caller", &[]);
        let config:Config=cosmwasm_std::from_json(br#"{"owner":"owner","keeper":"keeper","srt":"srt","lp":"lp-token","pause":"pause","router":"router","pair":"pair","minimum_pool_srt":"1","safety_reserve":"1","max_order":"1","daily_commitment":"1"}"#).unwrap();
        assert_eq!(config.batch_threshold, U::new(35_000_000_000));
        assert_eq!(config.keeper_share_bps, KEEPER_FIRST);
        let min = U::new(1_000_000_000);
        let target = U::new(500_000_000_000);
        assert_eq!(config.min_top_up, min);
        assert_eq!(config.keeper_target, target);
        CONFIG.save(d.as_mut().storage, &config).unwrap();
        let zero = U::zero();
        let now = env.block.time.seconds();
        let mut state = State {
            paused: false,
            history: History::new(now, U::one()),
            checkpoint: Pool {
                lunc: min,
                srt: min,
                shares: min,
            },
            checkpoint_height: env.block.height,
            lp_lunc: target,
            lp_srt: min,
            replace_srt: min,
            keeper_lunc: min - U::one(),
            day_start: now,
            committed: U::one(),
            keeper_paid: target,
            matched: zero,
            supplied_lunc: zero,
            supplied_srt: zero,
        };
        d.querier.update_wasm(|_| {
            SystemResult::Ok(ContractResult::Ok(
                to_json_binary(&pause::State {
                    paused: false,
                    owner: Addr::unchecked("owner"),
                })
                .unwrap(),
            ))
        });
        STATE.save(d.as_mut().storage, &state).unwrap();
        let pay = |deps: DepsMut| execute(deps, env.clone(), actor.clone(), ExecuteMsg::TopUp {});
        assert!(pay(d.as_mut()).is_err());
        state.keeper_lunc = min + min;
        STATE.save(d.as_mut().storage, &state).unwrap();
        d.querier.update_balance(
            "keeper",
            vec![coin((target - min + U::one()).u128(), DENOM)],
        );
        assert!(pay(d.as_mut()).is_err());
        d.querier
            .update_balance("keeper", vec![coin((target - min).u128(), DENOM)]);
        pay(d.as_mut()).unwrap();
        pay(d.as_mut()).unwrap();
        assert!(pay(d.as_mut()).is_err());
        let s = STATE.load(d.as_ref().storage).unwrap();
        assert_eq!(s.lp_lunc, target);
        assert_eq!(s.keeper_paid, target + min + min);
        let next = day(s, now + DAY);
        assert_eq!(next.keeper_paid, target + min + min);
        assert!(next.committed.is_zero());
    }
}
