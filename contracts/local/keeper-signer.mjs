import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { DirectSecp256k1HdWallet } from '@cosmjs/proto-signing';
import { address } from '../../src/onchain/config.mjs';

// The standalone keeper account pays for permissionless work. Its wallet file
// and unlock file stay outside the deployment manifest and the indexer process.
function privateFile(path) {
  assert.ok(path, 'Missing keeper credential path');
  const entry = statSync(path);
  assert.ok(entry.isFile() && entry.uid === process.getuid() && !(entry.mode & 0o077), 'Keeper credential file must be private and owner-readable');
  return readFileSync(path, 'utf8').trim();
}

export async function keeperSigner(deployment, env = process.env) {
  const expected = address(deployment.keeper_address);
  const signer = await DirectSecp256k1HdWallet.deserialize(
    privateFile(env.RACER_KEEPER_WALLET_FILE), privateFile(env.RACER_KEEPER_PASSWORD_FILE),
  );
  const [account] = await signer.getAccounts();
  assert.equal(account.address, expected, 'Keeper wallet does not match the mainnet manifest');
  assert.notEqual(expected, address(deployment.owner), 'Keeper must be separate from the contract owner');
  if (deployment.collapsar) assert.notEqual(expected, address(deployment.collapsar), 'Keeper must be separate from the treasury destination');
  return { signer, account };
}
