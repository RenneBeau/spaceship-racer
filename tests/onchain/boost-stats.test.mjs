import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../../src/onchain/store.mjs';
import { BoostStats, currentBoosts } from '../../src/onchain/boost-stats.mjs';
import { buildLeaderboards, rocketOdds, protectedRace } from '../../src/onchain/leaderboards.mjs';
import { replayRace } from '../../src/onchain/race-preview.mjs';
import { newRace, boost, step, parameters, healing } from '../../front/onchain/practice-engine.mjs';

const entry = (r,c,w,id) => ({ key:'pilot_entry', value: JSON.stringify([r,c,w,id]) });
const used = (r,c,w,id,counts,spent) => ({ key:'boost_used', value:JSON.stringify([r,c,w,id,...counts,spent]) });
const finish = (r,c) => [{ key:'race_ended',value:String(r) }, { key:'race_cycle',value:String(c) }];
test('settlements count member starts, late joiners, passive races and historical clan changes; rewinds restore totals', () => {
  const store = new Store(':memory:', 'boost-index');
  const index = store.boostStats;
  const commit = (height,attributes) => store.commit({height,hash:`b${height}`,time:'time'}, [{hash:`tx${height}`,index:0,participants:[],events:[{index:1,contract:'race',action:'advance_race',attributes}]}]);
  const lifetime = (filter,h=20) => index.lifetime(['race'],h,filter);
  try {
    commit(1,[entry(1,1,'a',5),entry(1,1,'b',5)]);
    commit(2,[used(1,1,'a',5,[4,0,0,0,0],'4000000'),used(1,1,'a',5,[0,2,0,1,1],'3100000')]);
    assert.equal(lifetime({wallet:'a'}).total,0);
    commit(3,finish(1,1));
    commit(4,[entry(2,1,'late',5), ...finish(2,1)]);
    commit(5,[entry(3,2,'a',6), entry(3,2,'b',null), used(3,2,'a',6,[0,0,9,0,0],'9007199254740993'), ...finish(3,2)]);
    const first = lifetime({clan:5});
    assert.deepEqual([first.total,first.spent,first.starts,first.boosted],[8,'7100000',5,1]);
    assert.equal(lifetime({wallet:'a'}).spent,'9007199261840993');
    assert.equal(lifetime({wallet:'b'}).starts,3);
    assert.equal(lifetime({clan:6},4).total,0);
    assert.equal(index.totals(['race'],5,{cycle:2}).get('a').temporary,9);
    assert.equal(index.totals(['race'],5,{race:2}).get('late').total,0);
    assert.equal(index.finishedCycle('race', 3, 5), 2);
    assert.deepEqual([...index.roster('race', 1, 1)].sort(), [['a', 5], ['b', 5]]);
    assert.equal(index.roster('race', 2, 3).get('a'), 6);
    store.db.exec(`DELETE FROM meta WHERE key='boost_index_v1'; DELETE FROM boost_entries; DELETE FROM boost_finishes; DELETE FROM boost_usage;`);
    const rebuilt = new BoostStats(store.db);
    assert.deepEqual(rebuilt.lifetime(['race'], 5, { clan: 5 }), first);
    store.db.exec(`DELETE FROM meta WHERE key='boost_index_v1'`);
    assert.deepEqual(new BoostStats(store.db).lifetime(['race'], 5, { clan: 5 }), first);
    store.rewind(4);assert.equal(lifetime({wallet:'a'}).total,8);
    store.rewind(2);assert.equal(lifetime({clan:5}).starts,0);
  } finally {store.close();}
});
test('preview, rankings and rocket odds share the protected target set without excluding solo rivals', () => {
  const snapshots = newRace().pilots.slice(0,3).map((p,i)=>[i+1,{...p, wallet:`p${i}`,race:4,utility_spent:'0',salvo:0}]);
  const clans = new Map([['p0',8],['p1',8],['p2',null]]);
  const actions = [{wallet:'p1',tick:1,kind:'temporary',count:3},{wallet:'p0',tick:1,kind:'rocket',count:40},{wallet:'p0',tick:2,kind:'heal',count:1,paid:'10000000'}];
  const result = replayRace({chainId:'test',game:'race',race:4,snapshots,actions,clans,throughTick:2,parameters,healing,seeds:new Map([[1,Buffer.alloc(32,7).toString('base64')]])});
  assert.equal(result.hits.length,16);assert.ok(result.hits.every(h=>h.target==='p2'));
  const live = currentBoosts(clans.keys(),result.usage,[{wallet:'p0',count:2}]);
  const players = [...clans].map(([wallet,clan])=>({wallet,player:result.players.get(wallet),score:{clan,score:'0'}}));
  const boards = buildLeaderboards({race:4,cycle:1},players,[],{race:live,cycle:live});
  for(const scope of ['race','cycle']) {
    const row=boards[scope].teams.find(t=>t.clanId===8);
    assert.deepEqual([row.boosts.total,row.boosts.rocket,row.boosts.heal,row.boosts.pending,row.boosts.spent],[19,16,0,2,'6200000']);
  }
  const rows=[{wallet:'p0',clanId:8,distance:'1'},{wallet:'p1',clanId:8,distance:'6'},{wallet:'p2',clanId:null,distance:'3'},{wallet:'p3',clanId:null,distance:'1'}];
  assert.deepEqual(rows.map(rocketOdds(rows,'p0',true)),[0,0,7500,2500]);
  assert.equal(rocketOdds(rows,'p2',true)(rows[3]),1250);
  assert.equal(rocketOdds(rows,'p0',false)(rows[1]),6000);
  assert.equal(protectedRace({},4),false);assert.equal(protectedRace({clan_protection_from:5},4),false);assert.equal(protectedRace({clan_protection_from:5},5),true);
});
test('practice tracks triggered effects separately from pending and refunded rockets',()=>{
  const race=newRace(); const p=race.player;
  for (const rival of race.pilots) if(rival!==p)rival.alive=false;
  boost(race,p,0,4);boost(race,p,3,10);
  assert.equal(p.boosts.total,4);assert.equal(p.boosts.pending,10);
  for(let i=0;i<60;i++)step(race,()=>.99999,false);
  assert.equal(p.boosts.pending,0);assert.equal(p.boosts.rocket,0);assert.equal(p.boosts.spent,'4000000');
});
