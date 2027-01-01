// A clan's denominator is member starts, not races on the global clock. A
// wallet enters automatically and stays active through the end of its cycle.
export const kinds = ['speed', 'acceleration', 'temporary', 'rocket', 'heal'];
export const emptyBoosts = () => ({ speed: 0, acceleration: 0, temporary: 0, rocket: 0, heal: 0, total: 0, spent: '0', starts: 0, boosted: 0, pending: 0 });
export function addBoosts(sum, row) {
  if (!row) return sum;
  for (const kind of kinds) { sum[kind] += row[kind]; sum.total += row[kind]; }
  sum.spent = String(BigInt(sum.spent) + BigInt(row.spent));
  sum.starts += row.starts; sum.boosted += row.boosted; sum.pending += row.pending;
  return sum;
}
export function currentBoosts(players, used, pending) {
  const totals = new Map();
  for (const wallet of players) {
    const row = addBoosts(emptyBoosts(), used?.get(wallet));
    row.starts = 1; row.boosted = Number(row.total > 0);
    totals.set(wallet, row);
  }
  for (const action of pending) {
    const row = totals.get(action.wallet);
    if (row) row.pending += Number(action.count);
  }
  return totals;
}

const positive = n => Number.isSafeInteger(n) && n > 0;
const quantity = n => Number.isSafeInteger(n) && n >= 0;
export class BoostStats {
  constructor(db) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS boost_entries(
      event INTEGER REFERENCES events(id) ON DELETE CASCADE, contract TEXT, cycle INTEGER, wallet TEXT, clan INTEGER, first_race INTEGER,
      PRIMARY KEY(contract,cycle,wallet));
      CREATE INDEX IF NOT EXISTS boost_by_wallet ON boost_entries(wallet,cycle);
      CREATE INDEX IF NOT EXISTS boost_by_clan ON boost_entries(clan,cycle);
      CREATE TABLE IF NOT EXISTS boost_finishes(
      event INTEGER REFERENCES events(id) ON DELETE CASCADE, contract TEXT, race INTEGER, cycle INTEGER, height INTEGER,
      PRIMARY KEY(contract,race));
      CREATE INDEX IF NOT EXISTS boost_by_cycle ON boost_finishes(contract,cycle,race);
      CREATE TABLE IF NOT EXISTS boost_usage(
      event INTEGER REFERENCES events(id) ON DELETE CASCADE, ordinal INTEGER, contract TEXT, race INTEGER, cycle INTEGER, wallet TEXT, clan INTEGER,
      speed INTEGER, acceleration INTEGER, temporary INTEGER, rocket INTEGER, heal INTEGER, spent TEXT, PRIMARY KEY(event,ordinal));
      CREATE INDEX IF NOT EXISTS usage_by_race ON boost_usage(contract,race,wallet);
      CREATE INDEX IF NOT EXISTS usage_by_wallet ON boost_usage(wallet,cycle);
      CREATE INDEX IF NOT EXISTS usage_by_clan ON boost_usage(clan,cycle);
      CREATE INDEX IF NOT EXISTS boost_queue ON events(contract,action,height) WHERE action='queue_block_boost';`);
    this.enter = db.prepare('INSERT OR IGNORE INTO boost_entries VALUES (?,?,?,?,?,?)');
    this.finish = db.prepare('INSERT OR IGNORE INTO boost_finishes VALUES (?,?,?,?,?)');
    this.record = db.prepare('INSERT OR IGNORE INTO boost_usage VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
    if (!db.prepare("SELECT 1 FROM meta WHERE key='boost_index_v1'").get()) db.transaction(() => {
      // Finish the read before inserting on this connection. Bound each
      // page because a combat batch can include many full hit records.
      const page = db.prepare("SELECT id,contract,height,attributes FROM events WHERE action='advance_race' AND id>? ORDER BY id LIMIT 100");
      let after = 0;
      for (;;) {
        const events = page.all(after);
        if (!events.length) break;
        for (const row of events) this.index(row.id, row.contract, row.height, JSON.parse(row.attributes));
        after = events.at(-1).id;
      }
      db.prepare("INSERT INTO meta VALUES ('boost_index_v1','1')").run();
    })();
  }
  index(id, contract, height, attributes) {
    let race, cycle;
    for (const [ordinal, { key, value }] of attributes.entries()) {
      if (key === 'race_ended') race = Number(value);
      if (key === 'race_cycle') cycle = Number(value);
      if (key !== 'pilot_entry' && key !== 'boost_used') continue;
      let row;
      try { row = JSON.parse(value); } catch { continue; }
      if (!Array.isArray(row)) continue;
      const [r, c, wallet, clan, ...counts] = row;
      if (!positive(r) || !positive(c) || typeof wallet !== 'string' || (clan !== null && !positive(clan))) continue;
      if (key === 'pilot_entry') this.enter.run(id, contract, c, wallet, clan, r);
      else {
        const spent = counts.pop();
        if (counts.length !== 5 || !counts.every(quantity) || typeof spent !== 'string' || !/^\d+$/.test(spent)) continue;
        this.record.run(id, ordinal, contract, r, c, wallet, clan, ...counts, spent);
      }
    }
    if (positive(race) && positive(cycle)) this.finish.run(id, contract, race, cycle, height);
  }
  // Use SQLite to group individual pilot starts. Only settled races enter these
  // totals. Keep micro-SRT in arbitrary precision, including lifetime sums.
  totals(contracts, height, { cycle, race, wallet, clan } = {}) {
    const filters = [`e.contract IN (${contracts.map(() => '?').join(',')})`, 'f.height<=?'];
    const params = [...contracts, height];
    for (const [field, value] of [['e.cycle', cycle], ['f.race', race], ['e.wallet', wallet], ['e.clan', clan]]) {
      if (value !== undefined) { filters.push(`${field}=?`); params.push(value); }
    }
    // Count passive starts in SQLite instead of shipping one row per member
    // per race to JS. Only actual charges need arbitrary-precision addition.
    const from = `FROM boost_entries e JOIN boost_finishes f
      ON f.contract=e.contract AND f.cycle=e.cycle AND f.race>=e.first_race`;
    const where = `WHERE ${filters.join(' AND ')}`;
    const totals = new Map();
    const starts = this.db.prepare(`SELECT e.wallet, COUNT(*) AS starts ${from} ${where} GROUP BY e.wallet`);
    for (const row of starts.iterate(...params)) {
      const who = clan ?? row.wallet;
      if (!totals.has(who)) totals.set(who, emptyBoosts());
      totals.get(who).starts += row.starts;
    }
    const usage = this.db.prepare(`SELECT u.* ${from} JOIN boost_usage u
      ON u.contract=f.contract AND u.race=f.race AND u.cycle=e.cycle AND u.wallet=e.wallet
      ${where} ORDER BY e.wallet,f.contract,f.race`);
    let last;
    for (const row of usage.iterate(...params)) {
      const key = `${row.wallet}:${row.contract}:${row.race}`;
      addBoosts(totals.get(clan ?? row.wallet), { ...row, starts: 0, boosted: Number(key !== last), pending: 0 });
      last = key;
    }
    return totals;
  }
  lifetime(contracts, height, filter) {
    return this.totals(contracts, height, filter).get(filter.wallet ?? filter.clan) ?? emptyBoosts();
  }
  finishedCycle(contract, race, height) {
    return this.db.prepare('SELECT cycle FROM boost_finishes WHERE contract=? AND race=? AND height<=?').get(contract, race, height)?.cycle;
  }
  roster(contract, cycle, race) {
    const rows = this.db.prepare('SELECT wallet,clan FROM boost_entries WHERE contract=? AND cycle=? AND first_race<=?');
    return new Map(rows.all(contract, cycle, race).map(row => [row.wallet, row.clan]));
  }
}
