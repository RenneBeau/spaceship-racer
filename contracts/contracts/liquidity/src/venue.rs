use crate::pricing::{error, Pool};
use crate::Config;
use cosmwasm_schema::cw_serde;
use cosmwasm_std::{coin, to_json_binary, Addr, Decimal, Deps, StdResult, Uint128 as U, WasmMsg};

pub const DENOM: &str = "uluna";
#[cw_serde]
pub enum Info {
    Token { contract_addr: String },
    NativeToken { denom: String },
}
#[cw_serde]
pub struct Asset {
    pub info: Info,
    pub amount: U,
}
fn token(cfg: &Config) -> Info {
    Info::Token {
        contract_addr: cfg.srt.to_string(),
    }
}
fn native() -> Info {
    Info::NativeToken {
        denom: DENOM.into(),
    }
}
#[cw_serde]
pub enum PairQuery {
    Pair {},
    Pool {},
    Simulation { offer_asset: Asset },
}
#[derive(serde::Deserialize)]
struct Pair {
    contract_addr: Addr,
    liquidity_token: Addr,
    asset_infos: [Info; 2],
    asset_decimals: [u8; 2],
}
#[cw_serde]
pub struct Reserves {
    pub assets: [Asset; 2],
    pub total_share: U,
}
#[derive(serde::Deserialize)]
struct Simulation {
    return_amount: U,
    commission_amount: U,
}
#[cw_serde]
pub enum Operation {
    TerraPort {
        offer_asset_info: Info,
        ask_asset_info: Info,
    },
}
#[cw_serde]
pub enum Trade {
    ExecuteSwapOperations {
        operations: Vec<Operation>,
        max_spread: Decimal,
        minimum_receive: U,
        to: Addr,
        deadline: u64,
    },
}
#[cw_serde]
pub enum Provide {
    ProvideLiquidity {
        assets: [Asset; 2],
        slippage_tolerance: Decimal,
        receiver: Addr,
        deadline: u64,
    },
}

pub fn verify(deps: Deps, cfg: &Config) -> StdResult<()> {
    let pair: Pair = deps
        .querier
        .query_wasm_smart(&cfg.pair, &PairQuery::Pair {})?;
    if pair.contract_addr != cfg.pair
        || pair.liquidity_token != cfg.lp
        || pair.asset_infos != [token(cfg), native()]
        || pair.asset_decimals != [6, 6]
    {
        return Err(error("unexpected SRT pair"));
    }
    Ok(())
}
pub fn pool(deps: Deps, cfg: &Config) -> StdResult<Pool> {
    let res: Reserves = deps
        .querier
        .query_wasm_smart(&cfg.pair, &PairQuery::Pool {})?;
    let [y, x] = res.assets;
    if y.info != token(cfg)
        || x.info != native()
        || y.amount < cfg.minimum_pool_srt
        || x.amount.is_zero()
        || res.total_share.is_zero()
    {
        return Err(error("invalid liquidity pool"));
    }
    Ok(Pool {
        lunc: x.amount,
        srt: y.amount,
        shares: res.total_share,
    })
}
pub fn check_output(deps: Deps, cfg: &Config, offer: U, minimum: U) -> StdResult<()> {
    let sim: Simulation = deps.querier.query_wasm_smart(
        &cfg.pair,
        &PairQuery::Simulation {
            offer_asset: Asset {
                info: native(),
                amount: offer,
            },
        },
    )?;
    if sim.return_amount < minimum
        || sim.return_amount - minimum > U::one()
        || sim.commission_amount != offer / U::new(50)
    {
        return Err(error("pair quote changed"));
    }
    Ok(())
}
pub fn swap(
    cfg: &Config,
    recipient: Addr,
    offer: U,
    minimum: U,
    deadline: u64,
) -> StdResult<WasmMsg> {
    Ok(WasmMsg::Execute {
        contract_addr: cfg.router.to_string(),
        funds: vec![coin(offer.u128(), DENOM)],
        msg: to_json_binary(&Trade::ExecuteSwapOperations {
            operations: vec![Operation::TerraPort {
                offer_asset_info: native(),
                ask_asset_info: token(cfg),
            }],
            max_spread: Decimal::percent(2),
            minimum_receive: minimum,
            to: recipient,
            deadline,
        })?,
    })
}
pub fn deposit(cfg: &Config, receiver: Addr, lunc: U, srt: U, deadline: u64) -> StdResult<WasmMsg> {
    Ok(WasmMsg::Execute {
        contract_addr: cfg.pair.to_string(),
        funds: vec![coin(lunc.u128(), DENOM)],
        msg: to_json_binary(&Provide::ProvideLiquidity {
            assets: [
                Asset {
                    info: token(cfg),
                    amount: srt,
                },
                Asset {
                    info: native(),
                    amount: lunc,
                },
            ],
            slippage_tolerance: Decimal::permille(5),
            receiver,
            deadline,
        })?,
    })
}
