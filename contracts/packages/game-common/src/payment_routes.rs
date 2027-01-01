//! Pool-only payment routes for live CW20s, alongside the original CL8Y router.
use crate::cl8y::{self, AssetInfo};
use cosmwasm_schema::cw_serde;
use cosmwasm_std::{to_json_binary, Addr, Decimal, Deps, StdError, StdResult, Uint128, WasmMsg};
use cw20::Cw20ExecuteMsg;

#[cw_serde]
pub enum Venue {
    Cl8yPairs { pairs: Vec<String> },
    TerraportViaLunc { router: String, native_tax_bps: u16 },
}

#[cw_serde]
pub struct PairProgress {
    pairs: Vec<Addr>,
    path: Vec<Addr>,
    hop: usize,
    before: Uint128,
    spread: Decimal,
    deadline: u64,
}

#[cw_serde]
struct Asset {
    info: AssetInfo,
    amount: Uint128,
}

#[derive(serde::Deserialize)]
struct PairInfo {
    asset_infos: [AssetInfo; 2],
}

#[cw_serde]
struct PoolOnly {
    pool_input: Uint128,
    book_input: Uint128,
    max_maker_fills: u32,
}

#[cw_serde]
enum PairQuery {
    Pair {},
    HybridReverseSimulation {
        ask_asset: Asset,
        hybrid: PoolOnly,
        trader: Option<String>,
        sender: Option<String>,
    },
}

#[derive(serde::Deserialize)]
struct ReverseQuote {
    offer_amount: Uint128,
}

#[cw_serde]
enum PairHook {
    Swap {
        max_spread: Decimal,
        min_return: Option<Uint128>,
        deadline: u64,
    },
}

#[cw_serde]
enum TerraportAsset {
    Token { contract_addr: String },
    NativeToken { denom: String },
}

#[cw_serde]
enum TerraportOperation {
    TerraPort {
        offer_asset_info: TerraportAsset,
        ask_asset_info: TerraportAsset,
    },
}

#[cw_serde]
enum TerraportQuery {
    ReverseSimulateSwapOperations {
        ask_amount: Uint128,
        operations: Vec<TerraportOperation>,
    },
}

#[cw_serde]
enum TerraportHook {
    ExecuteSwapOperations {
        operations: Vec<TerraportOperation>,
        minimum_receive: Uint128,
        max_spread: Decimal,
        to: String,
        deadline: u64,
    },
}

fn token(addr: &Addr) -> AssetInfo {
    AssetInfo::Token {
        contract_addr: addr.to_string(),
    }
}

fn terraport_operations(path: &[Addr]) -> Vec<TerraportOperation> {
    let lunc = TerraportAsset::NativeToken {
        denom: "uluna".into(),
    };
    vec![
        TerraportOperation::TerraPort {
            offer_asset_info: TerraportAsset::Token {
                contract_addr: path[0].to_string(),
            },
            ask_asset_info: lunc.clone(),
        },
        TerraportOperation::TerraPort {
            offer_asset_info: lunc,
            ask_asset_info: TerraportAsset::Token {
                contract_addr: path[1].to_string(),
            },
        },
    ]
}

pub fn validate(deps: Deps, path: &[Addr], venue: &Venue) -> StdResult<()> {
    match venue {
        Venue::Cl8yPairs { pairs } if !pairs.is_empty() && pairs.len() + 1 == path.len() => {
            for (hop, pair) in path.windows(2).zip(pairs) {
                let pair = deps.api.addr_validate(pair)?;
                let info: PairInfo = deps.querier.query_wasm_smart(pair, &PairQuery::Pair {})?;
                let assets = [token(&hop[0]), token(&hop[1])];
                if !info.asset_infos.contains(&assets[0]) || !info.asset_infos.contains(&assets[1])
                {
                    return Err(StdError::generic_err(
                        "pool assets do not match payment route",
                    ));
                }
            }
        }
        Venue::TerraportViaLunc {
            router,
            native_tax_bps,
        } if path.len() == 2 && *native_tax_bps < 10_000 => {
            deps.api.addr_validate(router)?;
        }
        _ => return Err(StdError::generic_err("invalid swap venue for route")),
    }
    Ok(())
}

pub fn quote(
    deps: Deps,
    recipient: &Addr,
    cl8y_router: &Addr,
    path: &[Addr],
    venue: Option<&Venue>,
    mut needed: Uint128,
) -> StdResult<Uint128> {
    match venue {
        Some(Venue::Cl8yPairs { pairs }) => {
            for (pair, output) in pairs.iter().zip(&path[1..]).rev() {
                let estimate: ReverseQuote = deps.querier.query_wasm_smart(
                    pair,
                    &PairQuery::HybridReverseSimulation {
                        ask_asset: Asset {
                            info: token(output),
                            amount: needed,
                        },
                        hybrid: PoolOnly {
                            pool_input: Uint128::one(),
                            book_input: Uint128::zero(),
                            max_maker_fills: 1,
                        },
                        trader: None,
                        sender: Some(recipient.to_string()),
                    },
                )?;
                needed = estimate.offer_amount;
            }
            Ok(needed)
        }
        Some(Venue::TerraportViaLunc {
            router,
            native_tax_bps,
        }) => {
            let mut operations = terraport_operations(path);
            let last = operations
                .pop()
                .ok_or_else(|| StdError::generic_err("missing Terraport swap"))?;
            let native: cl8y::Simulation = deps.querier.query_wasm_smart(
                router,
                &TerraportQuery::ReverseSimulateSwapOperations {
                    ask_amount: needed,
                    operations: vec![last],
                },
            )?;
            // Terraport's reverse query does not account for the tax on the
            // intermediate native transfer. Round the gross requirement up.
            let retained = u128::from(10_000 - native_tax_bps);
            let gross = native
                .amount
                .checked_multiply_ratio(10_000u128, retained)
                .map_err(|error| StdError::generic_err(error.to_string()))?;
            let gross = if gross.multiply_ratio(retained, 10_000u128) < native.amount {
                gross.checked_add(Uint128::one())?
            } else {
                gross
            };
            let estimate: cl8y::Simulation = deps.querier.query_wasm_smart(
                router,
                &TerraportQuery::ReverseSimulateSwapOperations {
                    ask_amount: gross,
                    operations,
                },
            )?;
            Ok(estimate.amount)
        }
        None => {
            let estimate: cl8y::Simulation = deps.querier.query_wasm_smart(
                cl8y_router,
                &cl8y::QueryMsg::ReverseSimulateSwapOperations {
                    ask_amount: needed,
                    operations: cl8y::operations(path),
                    trader: Some(recipient.to_string()),
                    sender: Some(recipient.to_string()),
                },
            )?;
            Ok(estimate.amount)
        }
    }
}

fn send(token: &Addr, to: &Addr, amount: Uint128, msg: cosmwasm_std::Binary) -> StdResult<WasmMsg> {
    Ok(WasmMsg::Execute {
        contract_addr: token.to_string(),
        funds: vec![],
        msg: to_json_binary(&Cw20ExecuteMsg::Send {
            contract: to.to_string(),
            amount,
            msg,
        })?,
    })
}

impl PairProgress {
    fn swap(&self, amount: Uint128, minimum: Uint128) -> StdResult<WasmMsg> {
        send(
            &self.path[self.hop],
            &self.pairs[self.hop],
            amount,
            to_json_binary(&PairHook::Swap {
                max_spread: self.spread,
                min_return: (self.hop + 1 == self.pairs.len()).then_some(minimum),
                deadline: self.deadline,
            })?,
        )
    }

    pub fn next(
        &mut self,
        deps: Deps,
        recipient: &Addr,
        minimum: Uint128,
    ) -> StdResult<Option<WasmMsg>> {
        if self.hop + 1 == self.pairs.len() {
            return Ok(None);
        }
        self.hop += 1;
        let output =
            cl8y::balance(deps, &self.path[self.hop], recipient)?.checked_sub(self.before)?;
        if output.is_zero() {
            return Err(StdError::generic_err("empty intermediate swap output"));
        }
        self.before = cl8y::balance(deps, &self.path[self.hop + 1], recipient)?;
        self.swap(output, minimum).map(Some)
    }
}

#[allow(clippy::too_many_arguments)]
pub fn start(
    deps: Deps,
    recipient: &Addr,
    cl8y_router: &Addr,
    path: Vec<Addr>,
    venue: Option<Venue>,
    amount: Uint128,
    minimum: Uint128,
    spread: Decimal,
    deadline: u64,
) -> StdResult<(WasmMsg, Option<PairProgress>)> {
    match venue {
        Some(Venue::Cl8yPairs { pairs }) => {
            let before = cl8y::balance(deps, &path[1], recipient)?;
            let progress = PairProgress {
                pairs: pairs.into_iter().map(Addr::unchecked).collect(),
                path,
                hop: 0,
                before,
                spread,
                deadline,
            };
            Ok((progress.swap(amount, minimum)?, Some(progress)))
        }
        Some(Venue::TerraportViaLunc { router, .. }) => Ok((
            send(
                &path[0],
                &Addr::unchecked(router),
                amount,
                to_json_binary(&TerraportHook::ExecuteSwapOperations {
                    operations: terraport_operations(&path),
                    minimum_receive: minimum,
                    max_spread: spread,
                    to: recipient.to_string(),
                    deadline,
                })?,
            )?,
            None,
        )),
        None => Ok((
            cl8y::swap(
                cl8y_router,
                &path,
                amount,
                minimum,
                spread,
                deadline,
                recipient,
            )?,
            None,
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use cosmwasm_std::{
        from_json, testing::mock_dependencies, ContractResult, SystemResult, WasmQuery,
    };

    #[test]
    fn terraport_quotes_gross_native_amount_and_keeps_final_minimum() {
        let mut deps = mock_dependencies();
        let path = vec![Addr::unchecked("srt"), Addr::unchecked("spaceusd")];
        let venue = Venue::TerraportViaLunc {
            router: "terraport".into(),
            native_tax_bps: 150,
        };
        let operations = terraport_operations(&path);
        deps.querier.update_wasm(move |query| {
            let WasmQuery::Smart { contract_addr, msg } = query else {
                panic!("expected a smart query");
            };
            assert_eq!(contract_addr, "terraport");
            let TerraportQuery::ReverseSimulateSwapOperations {
                ask_amount,
                operations: legs,
            } = from_json(msg).unwrap();
            let result = if legs == operations[1..] {
                assert_eq!(ask_amount.u128(), 500_000);
                2_000_001
            } else {
                assert_eq!(legs, operations[..1]);
                assert_eq!(ask_amount.u128(), 2_030_458);
                79_000_000
            };
            SystemResult::Ok(ContractResult::Ok(
                to_json_binary(&cl8y::Simulation {
                    amount: Uint128::new(result),
                })
                .unwrap(),
            ))
        });
        let recipient = Addr::unchecked("payment");
        let router = Addr::unchecked("cl8y");
        let minimum = Uint128::new(500_000);
        let amount = quote(
            deps.as_ref(),
            &recipient,
            &router,
            &path,
            Some(&venue),
            minimum,
        )
        .unwrap();
        assert_eq!(amount.u128(), 79_000_000);
        let (swap, progress) = start(
            deps.as_ref(),
            &recipient,
            &router,
            path.clone(),
            Some(venue),
            amount,
            minimum,
            Decimal::percent(2),
            42,
        )
        .unwrap();
        assert!(progress.is_none());
        let WasmMsg::Execute {
            contract_addr,
            msg,
            funds,
        } = swap
        else {
            panic!("expected CW20 send");
        };
        assert_eq!(contract_addr, "srt");
        assert!(funds.is_empty());
        let Cw20ExecuteMsg::Send {
            contract,
            amount: sent,
            msg,
        } = from_json(msg).unwrap()
        else {
            panic!("expected CW20 send hook");
        };
        assert_eq!(contract, "terraport");
        assert_eq!(sent, amount);
        assert_eq!(
            from_json::<TerraportHook>(msg).unwrap(),
            TerraportHook::ExecuteSwapOperations {
                operations: terraport_operations(&path),
                minimum_receive: minimum,
                max_spread: Decimal::percent(2),
                to: recipient.to_string(),
                deadline: 42,
            }
        );
    }
}
