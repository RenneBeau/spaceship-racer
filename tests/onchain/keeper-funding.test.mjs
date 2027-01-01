import test from 'node:test';
import assert from 'node:assert/strict';
import { Wallet, keeperAddress } from '../../front/onchain/wallet.mjs';

const pilot = 'terra1hcm3sjdzelk35z322thy2qvr429v80v0ktunk7';
function fixture() {
  const wallet = new Wallet({ chainId: 'columbus-5', gasPrice: '28.325', contracts: { liquidityEngine: 'engine', pause: 'pause' } });
  const config = { keeper: keeperAddress, owner: 'owner', pause: 'pause' };
  wallet.query = async address => address === 'engine' ? { config } : { paused: false, owner: 'owner' };
  wallet.address = pilot;
  wallet.signer = { getAccounts: async () => [{ address: pilot }] };
  wallet.signing = {
    getBalance: async () => ({ amount: '1001000000' }),
    simulate: async () => 200000,
    signAndBroadcast: async () => assert.fail('Unexpected transfer'),
  };
  return { wallet, config };
}

test('keeper contribution uses one native bank send for the exact gross amount plus simulated gas', async () => {
  const { wallet } = fixture();
  let simulated;
  wallet.signing.simulate = async (_, messages) => { simulated = messages; return 200000; };
  wallet.signing.signAndBroadcast = async (sender, messages, fee) => {
    assert.equal(sender, pilot);
    assert.deepEqual(messages, simulated);
    assert.deepEqual(messages, [{ typeUrl: '/cosmos.bank.v1beta1.MsgSend', value: {
      fromAddress: pilot, toAddress: 'terra1j7ps96vhu58t0p8fk2j3vspfqvl2emhv58377g', amount: [{ denom: 'uluna', amount: '100123456' }],
    } }]);
    assert.deepEqual(fee.amount, [{ denom: 'uluna', amount: '7364500' }]);
    return { code: 0, height: 123 };
  };
  assert.equal((await wallet.fundKeeper('100.123456')).height, 123);
});

test('keeper transfer refuses redirected funds, invalid amounts, insufficient gas and a changed account', async () => {
  const { wallet, config } = fixture();
  await assert.rejects(wallet.fundKeeper('0'), /greater than zero/);
  await assert.rejects(wallet.fundKeeper('0.0000001'), /decimal/);
  await assert.rejects(wallet.fundKeeper('1000'), /including estimated gas/);
  config.keeper = pilot;
  await assert.rejects(wallet.fundKeeper('100'), /configuration changed/);
  config.keeper = keeperAddress;
  wallet.signer.getAccounts = async () => [{ address: 'another-pilot' }];
  await assert.rejects(wallet.fundKeeper('100'), /Wallet changed/);
  wallet.config.chainId = 'spaceship-racer-local';
  await assert.rejects(wallet.fundKeeper('100'), /network/);
});
