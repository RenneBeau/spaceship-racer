use cosmwasm_std::{
    from_json,
    testing::{mock_dependencies, mock_env, mock_info, MockApi, MockQuerier, MockStorage},
    to_json_binary, Addr, ContractResult, Empty, Env, OwnedDeps, SystemResult, Uint128, Uint256,
    WasmQuery,
};
use cw20::{BalanceResponse, Cw20ReceiveMsg};
use racer_rewards::{
    execute, instantiate, migrate, query, ExecuteMsg, InstantiateMsg, MigrateMsg, QueryMsg,
    ReceiveMsg, State,
};

type TestDeps = OwnedDeps<MockStorage, MockApi, MockQuerier, Empty>;
fn state(deps: &TestDeps, env: &Env) -> State {
    from_json(query(deps.as_ref(), env.clone(), QueryMsg::State {}).unwrap()).unwrap()
}
fn clock(deps: &mut TestDeps, race: u64, start_height: u64) {
    deps.querier.update_wasm(move |request| {
        let WasmQuery::Smart { contract_addr, msg } = request else {
            panic!("unexpected query")
        };
        let result = match (contract_addr.as_str(), msg.as_slice()) {
            ("gateway", br#"{"reinvestment_config":{}}"#) => {
                br#"{"owner":"owner","allocator":"engine","backing_rewards":"cosmos2contract"}"#
                    .to_vec()
            }
            ("engine", br#"{"config":{}}"#) => {
                br#"{"owner":"owner","rewards":"gateway","parameters":{}}"#.to_vec()
            }
            ("engine", br#"{"state":{}}"#) => {
                format!(r#"{{"race":{race},"start_height":{start_height},"cycle":1}}"#).into_bytes()
            }
            ("spaceusd" | "srt", _) => to_json_binary(&BalanceResponse {
                balance: Uint128::new(2_000_000_000),
            })
            .unwrap()
            .to_vec(),
            _ => panic!("unexpected smart query: {request:?}"),
        };
        SystemResult::Ok(ContractResult::Ok(result.into()))
    });
}
fn run(deps: &mut TestDeps, env: &Env, sender: &str, msg: ExecuteMsg) {
    execute(deps.as_mut(), env.clone(), mock_info(sender, &[]), msg).unwrap();
}
fn fund(deps: &mut TestDeps, env: &Env, token: &str, amount: u128) {
    run(
        deps,
        env,
        token,
        ExecuteMsg::Receive(Cw20ReceiveMsg {
            sender: "pilot".into(),
            amount: Uint128::new(amount),
            msg: to_json_binary(&ReceiveMsg::Fund {}).unwrap(),
        }),
    );
}
fn fixture() -> (TestDeps, Env) {
    let mut deps = mock_dependencies();
    let env = mock_env();
    clock(&mut deps, 0, 0);
    instantiate(
        deps.as_mut(),
        env.clone(),
        mock_info("owner", &[]),
        InstantiateMsg {
            owner: "owner".into(),
            allocator: "gateway".into(),
            spaceusd: "spaceusd".into(),
            srt: "srt".into(),
            annual_bps: 2500,
        },
    )
    .unwrap();
    cw2::set_contract_version(&mut deps.storage, "spaceship-racer/rewards", "0.1.0").unwrap();
    fund(&mut deps, &env, "spaceusd", 1_000_000_000);
    fund(&mut deps, &env, "srt", 123);
    (deps, env)
}
fn upgrade(deps: &mut TestDeps, env: &Env) -> cosmwasm_std::StdResult<cosmwasm_std::Response> {
    migrate(
        deps.as_mut(),
        env.clone(),
        MigrateMsg {
            engine: "engine".into(),
        },
    )
}
#[test]
fn migrated_pool_restores_booked_presale_release_and_starts_without_backdating() {
    let (mut deps, mut env) = fixture();
    env.block.time = env.block.time.plus_seconds(60);
    run(&mut deps, &env, "anyone", ExecuteMsg::Checkpoint {});
    assert_eq!(state(&deps, &env).available.spaceusd, Uint128::new(475));
    let receipt = upgrade(&mut deps, &env).unwrap();
    assert!(receipt.messages.is_empty());
    assert!(upgrade(&mut deps, &env).is_err());
    let fixed = state(&deps, &env);
    assert_eq!(fixed.checkpoint_time, 0);
    assert_eq!(fixed.reserve, Uint128::new(1_000_000_000));
    assert_eq!(fixed.available.spaceusd, Uint128::zero());
    assert_eq!(fixed.available.srt, Uint128::new(123));
    assert_eq!(fixed.accrual_remainder, Uint256::zero());
    assert_eq!(fixed.allocator, Addr::unchecked("gateway"));
    env.block.time = env.block.time.plus_seconds(15 * 86400);
    run(&mut deps, &env, "anyone", ExecuteMsg::Checkpoint {});
    run(
        &mut deps,
        &env,
        "owner",
        ExecuteMsg::Configure {
            allocator: None,
            annual_bps: Some(2500),
            paused: None,
        },
    );
    fund(&mut deps, &env, "spaceusd", 500_000_000);
    fund(&mut deps, &env, "srt", 10);
    clock(&mut deps, 1, 0);
    run(&mut deps, &env, "anyone", ExecuteMsg::Checkpoint {});
    clock(&mut deps, 1, env.block.height + 1);
    env.block.time = env.block.time.plus_seconds(3600);
    run(&mut deps, &env, "anyone", ExecuteMsg::Checkpoint {});
    assert_eq!(state(&deps, &env).checkpoint_time, 0);
    env.block.height += 1;
    env.block.time = env.block.time.plus_seconds(6);
    run(&mut deps, &env, "gateway", ExecuteMsg::Checkpoint {});
    let first = state(&deps, &env);
    assert_eq!(first.checkpoint_time, env.block.time.seconds());
    assert_eq!(first.reserve, Uint128::new(1_500_000_000));
    assert_eq!(first.available.spaceusd, Uint128::zero());
    assert_eq!(first.available.srt, Uint128::new(133));
    deps.querier
        .update_wasm(|_| panic!("race gate must be removed after activation"));
    env.block.time = env.block.time.plus_seconds(60);
    run(&mut deps, &env, "anyone", ExecuteMsg::Checkpoint {});
    let accrued = state(&deps, &env);
    assert_eq!(accrued.available.spaceusd, Uint128::new(712));
    assert_eq!(accrued.reserve + accrued.available.spaceusd, first.reserve);
}
#[test]
fn migration_rejects_wrong_engine_launched_game_and_outstanding_claims() {
    let (mut deps, mut env) = fixture();
    assert!(migrate(
        deps.as_mut(),
        env.clone(),
        MigrateMsg {
            engine: "wrong".into()
        }
    )
    .is_err());
    clock(&mut deps, 1, 0);
    assert!(upgrade(&mut deps, &env).is_err());
    clock(&mut deps, 0, 0);
    env.block.time = env.block.time.plus_seconds(60);
    run(
        &mut deps,
        &env,
        "gateway",
        ExecuteMsg::Allocate {
            recipients: vec![racer_rewards::Allocation {
                wallet: "winner".into(),
                spaceusd: Uint128::new(1),
                srt: Uint128::zero(),
            }],
        },
    );
    let before = state(&deps, &env);
    assert!(upgrade(&mut deps, &env).is_err());
    assert_eq!(state(&deps, &env), before);
}
