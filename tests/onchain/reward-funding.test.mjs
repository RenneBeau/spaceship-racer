import test from 'node:test';
import assert from 'node:assert/strict';
import { toBech32 } from '@cosmjs/encoding';
import { Wallet } from '../../front/onchain/wallet.mjs';

const address = n => toBech32('terra', new Uint8Array(32).fill(n));
const spaceusd = address(1), pool = address(2), gateway = address(3), treasury = address(4);
function fixture(target = pool) {
  const wallet = new Wallet({ spaceusd, tokens: [{ address: spaceusd, decimals: 6 }],
    contracts: { capitalTreasury: treasury, rewards: gateway, backingRewards: pool } });
  wallet.address = 'pilot';
  wallet.query = async (contract, msg) => {
    if (contract === treasury) return { reward_pool: target, spaceusd };
    if (contract === pool) return { spaceusd, paused: false };
    assert.equal(contract, spaceusd);
    assert.equal(msg.balance.address, 'pilot');
    return { balance: '1234567' };
  };
  wallet.execute = async () => assert.fail('Unexpected wallet approval');
  return wallet;
}

test('providing SpaceUSD sends exactly the requested amount to the backing pool with the funding hook', async () => {
  const wallet = fixture();
  wallet.execute = async messages => messages;
  const messages = await wallet.provideSpaceUSD('1.234567');
  assert.equal(messages.length, 1);
  assert.equal(messages[0].contractAddress, spaceusd);
  assert.deepEqual(messages[0].funds, []);
  const { send } = messages[0].msg;
  assert.equal(send.contract, pool);
  assert.equal(send.amount, '1234567');
  assert.deepEqual(JSON.parse(Buffer.from(send.msg, 'base64')), { fund: {} });
});

test('reward funding blocks invalid amounts, insufficient funds and mismatched destinations before approval', async () => {
  const wallet = fixture();
  await assert.rejects(wallet.provideSpaceUSD('0'), /greater than zero/);
  await assert.rejects(wallet.provideSpaceUSD('0.0000001'), /decimal/);
  await assert.rejects(wallet.provideSpaceUSD('1.234568'), /Insufficient/);
  await assert.rejects(fixture(gateway).provideSpaceUSD('1'), /configuration changed/);
});
