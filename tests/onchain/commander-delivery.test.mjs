import test from 'node:test';
import assert from 'node:assert/strict';
import { toBech32 } from '@cosmjs/encoding';
import { Wallet } from '../../front/onchain/wallet.mjs';
const addr = n => toBech32('terra', new Uint8Array(32).fill(n));
const contracts = { recruitment: addr(1), randomness: addr(2), commanderCollection: addr(3) };
function fixture(job = {}) {
  const wallet = new Wallet({ chainId: 'columbus-5', contracts });
  wallet.address = 'pilot';
  wallet.execute = async () => assert.fail('Unexpected payment or signing prompt');
  wallet.query = async (target, msg) => {
    if (msg.config) return { randomness: contracts.randomness, collection: contracts.commanderCollection };
    if (msg.job) return { id: msg.job.id, wallet: 'pilot', completed: false, ...job };
    if (msg.request) {
      assert.equal(target, contracts.randomness);
      assert.equal(msg.request.consumer, contracts.recruitment);
      return { round: 45, randomness: msg.request.id === 1 ? null : 'verified' };
    }
    assert.fail('Unexpected query');
  };
  return wallet;
}
test('two paid draws use a single approval, no SRT transfer and only the missing proof', async t => {
  const wallet = fixture();
  t.mock.method(globalThis, 'fetch', async url => {
    assert.ok(url.endsWith('/public/45'));
    return Response.json({ round: 45, signature: 'aa'.repeat(48) });
  });
  wallet.execute = async messages => messages;
  const calls = await wallet.finishDraws([1, 2]);
  assert.deepEqual(calls.map(m => m.contractAddress), [contracts.randomness, contracts.recruitment, contracts.recruitment]);
  assert.ok(calls.every(m => !m.funds.length && !m.msg.send));
  assert.equal(calls[0].msg.submit.id, 1);
  assert.equal(calls[0].msg.submit.consumer, contracts.recruitment);
  assert.equal(Buffer.from(calls[0].msg.submit.signature, 'base64').length, 48);
  assert.deepEqual(calls.slice(1).map(m => m.msg), [{ fulfill: { id: 1 } }, { fulfill: { id: 2 } }]);
});
test('delivery refuses duplicate IDs, wrong owner, completed jobs or an unrelated beacon', async t => {
  await assert.rejects(fixture().finishDraws([1, 1]), /pending draws/);
  await assert.rejects(fixture({ wallet: 'other' }).finishDraws([1]), /another wallet/);
  await assert.rejects(fixture({ completed: true }).finishDraws([1]), /already delivered/);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ round: 46, signature: 'aa'.repeat(48) }));
  await assert.rejects(fixture().finishDraws([1]), /Invalid draw proof/);
});
test('a pending job beyond the first history page blocks another SRT draw', async () => {
  const wallet = fixture();
  wallet.query = async (_, { jobs }) => jobs.start_after === null ? Array.from({ length: 50 }, (_, i) => ({ id: i + 1, completed: true })) : [{ id: 51, completed: false }];
  await assert.rejects(wallet.recruit(1), /pending draw/);
});
