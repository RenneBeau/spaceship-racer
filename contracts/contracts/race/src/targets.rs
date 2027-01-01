//! Exclude a bounded set of friendly intervals from the distance draw.
//! Keep the real tree intact: winners and other salvos still use every fleet.
use crate::{math::*, motion, project_to, registry, state::*};
use cosmwasm_std::{Deps, StdResult, Uint128};

pub(crate) struct Targets {
    excluded: Vec<(u16, Uint128, Uint128)>,
    total: Uint128,
}

impl Targets {
    // Keep roster lookup separate from combat (Terra: 100 Wasm locals).
    #[inline(never)]
    pub fn new(
        deps: Deps,
        config: &Config,
        state: &State,
        attacker: &Player,
        index: u16,
    ) -> StdResult<Self> {
        let mut indices = vec![index];
        if config
            .clan_protection_from
            .is_some_and(|first| state.race >= first)
        {
            if let Some(clans) = &config.clans {
                if let Some(id) = CYCLE_PLAYERS
                    .load(deps.storage, (state.cycle, &attacker.wallet))?
                    .clan
                {
                    // The clan contract normalizes `members` only at BeginCycle.
                    // Never use next_members, which can change during combat.
                    let clan: racer_clans::Clan = deps
                        .querier
                        .query_wasm_smart(clans, &racer_clans::QueryMsg::Clan { id })?;
                    for wallet in &clan.members {
                        if wallet == attacker.wallet {
                            continue;
                        }
                        if let Some((race, i)) = INDEX.may_load(deps.storage, wallet)? {
                            if (state.registry_enabled || race == state.race)
                                && i <= state.participants
                                && CYCLE_PLAYERS
                                    .may_load(deps.storage, (state.cycle, wallet))?
                                    .and_then(|p| p.clan)
                                    == Some(id)
                            {
                                indices.push(i);
                            }
                        }
                    }
                }
            }
        }
        indices.sort_unstable();
        indices.dedup();
        let mut total = Uint128::zero();
        let mut excluded = Vec::with_capacity(indices.len());
        for i in indices {
            let mut player = registry::load_player(deps.storage, state, i)?;
            let before = if config.accounting_version > 0 {
                project_to(config, &mut player, state.tick)?;
                motion::prefix(deps.storage, state, i - 1)?
            } else {
                prefix(deps.storage, state, i - 1)?
            };
            let width = weight(&player)?;
            if !width.is_zero() {
                total = total.checked_add(width)?;
                excluded.push((i, before, width));
            }
        }
        Ok(Self { excluded, total })
    }
    pub fn eligible(&self, distance: Uint128) -> StdResult<Uint128> {
        Ok(distance.checked_sub(self.total)?)
    }
    pub fn expand(&self, mut offset: Uint128) -> StdResult<Uint128> {
        for &(_, before, width) in &self.excluded {
            if offset < before {
                break;
            }
            offset = offset.checked_add(width)?;
        }
        Ok(offset)
    }
    // Only the enemy hit by this shot can change weight during the salvo.
    pub fn hit(&mut self, enemy: u16, lost: Uint128) -> StdResult<()> {
        for (i, before, _) in &mut self.excluded {
            if *i == enemy {
                return Err(fail("ineligible rocket target"));
            }
            if *i > enemy {
                *before = before.checked_sub(lost)?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn intervals_remain_correct_when_an_earlier_enemy_is_destroyed() {
        let mut targets = Targets {
            excluded: vec![
                (2, Uint128::new(2), Uint128::new(8)),
                (4, Uint128::new(13), Uint128::new(7)),
            ],
            total: Uint128::new(15),
        };
        let expand = |t: &Targets, n| {
            (0..n)
                .map(|i| t.expand(Uint128::new(i)).unwrap().u128())
                .collect::<Vec<_>>()
        };
        assert_eq!(expand(&targets, 6), [0, 1, 10, 11, 12, 20]);
        targets.hit(1, Uint128::new(2)).unwrap();
        assert_eq!(expand(&targets, 4), [8, 9, 10, 18]);
        targets.hit(3, Uint128::new(3)).unwrap();
        assert_eq!(expand(&targets, 1), [15]);
    }
}
