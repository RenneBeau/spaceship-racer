import { readFileSync, statSync } from 'node:fs';
import assert from 'node:assert/strict';
const localLimit = 819200; // Verified by the pinned LocalTerra StoreCode rejection.
// Terra rejects StoreCode if even one function exceeds 100 local variables.
// Decode the Wasm code section (unsigned LEB128 lengths and local groups).
function maxLocals(wasm) {
  let offset = 8, max = 0;
  function read() {
    let value = 0;
    for (let shift = 0; shift <= 28; shift += 7) {
      const byte = wasm.readUInt8(offset++);
      value += (byte & 127) * 2 ** shift;
      if (byte < 128) return value;
    }
    throw Error('Invalid Wasm length');
  }
  while (offset < wasm.length) {
    const section = wasm.readUInt8(offset++), size = read();
    if (section !== 10) { offset += size; continue; }
    for (let functions = read(); functions > 0; functions--) {
      const length = read(), end = offset + length;
      let locals = 0;
      for (let groups = read(); groups > 0; groups--) { locals += read(); offset++; }
      max = Math.max(max, locals);
      offset = end;
    }
    return max;
  }
  throw Error('Missing Wasm code section');
}
const contracts = ['race', 'reinvestment', 'beacon_verifier', 'skins', 'clans', 'payments', 'liquidity', 'treasury', 'rewards', 'fleet', 'equipment', 'collection', 'randomness', 'marketplace', 'recruitment', 'pause'];
const sizes = process.argv.includes('--dex-only') ? {} : Object.fromEntries(contracts.map(name => {
  const wasm = readFileSync(new URL(`../target/wasm32-unknown-unknown/release/racer_${name}.wasm`, import.meta.url));
  const bytes = wasm.length, locals = maxLocals(wasm);
  assert.ok(locals <= 100, `${name}: ${locals} locals exceeds Terra limit 100`);
  assert.ok(bytes <= localLimit, `${name}: ${bytes} bytes exceeds verified local limit ${localLimit}`);
  return [name, bytes];
}));
const dexBytes = {};
if (process.argv.includes('--dex-only') || process.argv.includes('--with-dex')) {
  for (const name of ['factory', 'router', 'pair']) {
    const base = `../../vendor/cl8y-dex-terraclassic/smartcontracts/target/wasm32-unknown-unknown/release/cl8y_dex_${name}`;
    const raw = statSync(new URL(`${base}.wasm`, import.meta.url)).size;
    const optimized = statSync(new URL(`${base}.optimized.wasm`, import.meta.url)).size;
    assert.ok(optimized <= localLimit, `CL8Y ${name}: ${optimized} exceeds local limit ${localLimit}`);
    dexBytes[name] = { raw, optimized };
  }
}
console.log(JSON.stringify({ verifiedLocalWasmLimit: localLimit, artifactBytes: sizes, dexBytes }, null, 2));
