import test from 'node:test';
import assert from 'node:assert/strict';
import { QuerySmartContractStateRequest, QuerySmartContractStateResponse } from 'cosmjs-types/cosmwasm/wasm/v1/query';
import { QueryBalanceResponse } from 'cosmjs-types/cosmos/bank/v1beta1/query';
import { Chain } from '../../src/onchain/chain.mjs';

const unavailable = () => Response.json({ code: 14, message: 'connection error: transport: Error while dialing: dial tcp 0.0.0.0:9090: connect: connection refused' }, { status: 503 });
const rpcResponse = (height, bytes) => Response.json({ result: { response: { height, code: 0, value: Buffer.from(bytes).toString('base64') } } });

test('gRPC outage switches smart and native balance reads to the same committed block', async () => {
  let lcdCalls = 0, rpcCalls = 0;
  const chain = new Chain({ lcd: 'https://lcd', rpc: 'https://rpc' }, async (url, options) => {
    if (url.startsWith('https://lcd/')) { lcdCalls++; return unavailable(); }
    rpcCalls++;
    const { method, params } = JSON.parse(options.body);
    assert.equal(method, 'abci_query');
    assert.equal(params.height, '42');
    if (params.path === '/cosmos.bank.v1beta1.Query/Balance') {
      return rpcResponse('42', QueryBalanceResponse.encode({ balance: { denom: 'uluna', amount: '987654321' } }).finish());
    }
    assert.equal(params.path, '/cosmwasm.wasm.v1.Query/SmartContractState');
    const req = QuerySmartContractStateRequest.decode(Buffer.from(params.data, 'hex'));
    assert.equal(req.address, 'fleet');
    assert.deepEqual(JSON.parse(Buffer.from(req.queryData)), { config: {} });
    return rpcResponse('42', QuerySmartContractStateResponse.encode({ data: Buffer.from('{"players":3}') }).finish());
  });
  const read = () => chain.smart('fleet', { config: {} }, 42);
  assert.deepEqual(await Promise.all([read(), read()]), [{ players: 3 }, { players: 3 }]);
  assert.equal((await chain.balance('pilot', 42)).balance.amount, '987654321');
  assert.equal(lcdCalls, 1);
  assert.equal(rpcCalls, 2);
});

test('fallback never substitutes a different block or caches an outage as a missing player', async () => {
  const chain = new Chain({ lcd: 'https://lcd', rpc: 'https://rpc' }, async url => url === 'https://rpc' ? rpcResponse('41', []) : unavailable());
  const player = () => chain.smart('race', { player: { wallet: 'pilot' } }, 42, true);
  await assert.rejects(player(), /pinned query height/);
  chain.fetch = async () => rpcResponse('42', QuerySmartContractStateResponse.encode({ data: Buffer.from('{"race":1}') }).finish());
  assert.deepEqual(await player(), { race: 1 });
});

test('legitimate contract errors stay on the primary path', async () => {
  const chain = new Chain({ lcd: 'https://lcd' }, async () => Response.json({ code: 6, message: 'invalid ship purchase: query wasm contract failed' }, { status: 500 }));
  chain.rpc = async () => assert.fail('must not retry a rejected quote');
  await assert.rejects(chain.smart('fleet', { quote: {} }, 42), /invalid ship purchase/);
});
