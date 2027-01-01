import test from 'node:test';
import assert from 'node:assert/strict';
import { fromBase64, fromUtf8 } from '@cosmjs/encoding';
import { LUNC, supportsLunc, wrapAmount } from '../../front/onchain/native-lunc.mjs';
import { Wallet } from '../../front/onchain/wallet.mjs';

const clunc = 'terra1437qslye72t7qmmahn4t5chz50r8a62g45phwkquwpyu2l62u6ksqssgdg';
const mapper = 'terra1xuuuhpmyd5t29ry7mydg7ra2q2phrwhx7j28nx7x9sjw6zznkumsz0nmd2';
const treasury = 'terra16j5u6ey7a84g40sr3gd94nzg5w5fm45046k9s2347qhfpwm5fr6sem3lr2';
const config = { chainId: 'columbus-5', tokens: [{ address: clunc, decimals: 6 }], gasPrice: '28.325',
  spaceusd: 'terra1cvd5cgrs8rrl96hte34n57497u5f9cwuv3e6ztxgetkx4uzmcdyswv79zl',
  contracts: { payments: 'terra1d935eskcwktay3cjtpufxu4x7qd79mjcusd4v8qma002ax9xnuqs5qz3v3', pause: 'pause' } };
const args = ['buy', 'racer', 1, LUNC, 'terra1kmcxx30ddl7qnj5p74py7g6xm5x4dn2zmq6jem'];
function fixture(settings = {}) {
  const wallet = new Wallet(config);
  wallet.address = 'pilot';
  wallet.reader = async () => ({ getBlock: async () => ({ header: { time: new Date(1000 * 1000).toISOString() } }) });
  wallet.query = async (contract, msg) => {
    if (contract === 'pause') return { paused: false };
    if (contract === mapper) return msg.config ? { treasury, paused: false, fee_wrap_bps: 200, ...settings } : { denom: LUNC, cw20_addr: clunc };
    if (contract === treasury) return msg.config ? { wrapping_paused: false } : { wrappers: [{ denom: LUNC, wrapper: mapper }] };
    assert.equal(contract, config.contracts.payments);
    assert.equal(msg.quote.token, clunc);
    assert.equal(msg.quote.wallet, 'pilot');
    return { price: '530000', maximum_price: '530110', estimated_offer: '10049263946', valid_until: 1300, route: [clunc, config.spaceusd] };
  };
  return wallet;
}

test('native deposit is minimal and mints exactly the requested amount across fee rounding boundaries', () => {
  for (const fee of [0, 51, 200, 201]) {
    const mint = gross => gross - gross * BigInt(fee) / 10000n;
    for (const net of [1n, 49n, 50n, 980000n, 10250249225n, 9007199254740993n]) {
      const gross = BigInt(wrapAmount(net, fee));
      assert.equal(mint(gross), net);
      assert.ok(mint(gross - 1n) < net);
    }
  }
  for (const fee of [undefined, -1, 1.5, 10000]) assert.throws(() => wrapAmount(1, fee));
});

test('one approval wraps the full buffered payment and preserves referral, price cap and deadline', async () => {
  const wallet = fixture();
  const quote = await wallet.quoteShip(...args);
  let calls = 0;
  wallet.execute = async messages => { calls++; return messages; };
  const [wrap, pay] = await wallet.buyShip(...args, 200, quote);
  assert.equal(calls, 1);
  assert.equal(wrap.contractAddress, treasury);
  assert.deepEqual(wrap.funds, [{ denom: 'uluna', amount: '10459437984' }]);
  assert.equal(pay.contractAddress, clunc);
  assert.equal(pay.msg.send.amount, '10250249225');
  assert.equal(wrap.msg.wrap_deposit_with_minimum.minimum_receive, pay.msg.send.amount);
  assert.equal(pay.msg.send.contract, config.contracts.payments);
  const hook = JSON.parse(fromUtf8(fromBase64(pay.msg.send.msg)));
  assert.equal(hook.purchase.buy.sponsor, args[4]);
  assert.equal(hook.minimum_receive, '530110');
  assert.equal(hook.maximum_price, '530110');
  assert.equal(hook.deadline, 1300);
  await assert.rejects(wallet.buyShip(...args, 200, { ...quote, valid_until: 999 }), /expired/);
  wallet.address = 'another pilot';
  await assert.rejects(wallet.buyShip(...args, 200, quote), /connected wallet/);
  assert.equal(calls, 1);
});

test('wrong network, paused or redirected wrapper, and insufficient gas stop native checkout', async () => {
  assert.equal(supportsLunc({ ...config, chainId: 'spaceship-racer-local' }), false);
  await assert.rejects(fixture({ paused: true }).quoteShip(...args), /paused/);
  await assert.rejects(fixture({ treasury: config.contracts.payments }).quoteShip(...args), /configuration changed/);
  const wallet = fixture();
  const quote = await wallet.quoteShip(...args);
  wallet.signer = { getAccounts: async () => [{ address: wallet.address }] };
  wallet.signing = {
    getBalance: async () => ({ amount: String(BigInt(quote.native.gross) + 1n) }),
    simulate: async () => 4000000,
    executeMultiple: () => assert.fail('must not request a signature'),
  };
  await assert.rejects(wallet.buyShip(...args, 200, quote), /including estimated gas/);
});
