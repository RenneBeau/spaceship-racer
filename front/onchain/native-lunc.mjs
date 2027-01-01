import { amount, instruction, shipPayment } from './transactions.mjs';

// Native LUNC is a checkout option, not an additional gateway/marketplace token.
export const LUNC = 'uluna';
const clunc = 'terra1437qslye72t7qmmahn4t5chz50r8a62g45phwkquwpyu2l62u6ksqssgdg';
export const mapper = 'terra1xuuuhpmyd5t29ry7mydg7ra2q2phrwhx7j28nx7x9sjw6zznkumsz0nmd2';
export const treasury = 'terra16j5u6ey7a84g40sr3gd94nzg5w5fm45046k9s2347qhfpwm5fr6sem3lr2';

export function supportsLunc(config) {
  return config.chainId === 'columbus-5' && config.tokens.some(t => t.address === clunc && t.decimals === 6);
}

export function wrapAmount(net, feeBps) {
  if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps >= 10000) throw new Error('Invalid LUNC wrap fee');
  // Mint = gross - floor(gross * fee / 10000). Invert for the smallest exact deposit.
  return amount((BigInt(amount(net)) - 1n) * 10000n / (10000n - BigInt(feeBps)) + 1n);
}

export async function quoteLunc(config, query, wallet, purchase) {
  if (!supportsLunc(config)) throw new Error('Native LUNC checkout is unavailable on this network');
  const [quote, settings, mapping, deposit, wrappers] = await Promise.all([
    query(config.contracts.payments, { quote: { wallet, token: clunc, purchase } }),
    query(mapper, { config: {} }),
    query(mapper, { denom_mapping: { denom: LUNC } }),
    query(treasury, { config: {} }),
    query(treasury, { denom_wrappers: {} }),
  ]);
  if (settings.paused !== false || deposit.wrapping_paused !== false) throw new Error('LUNC wrapping is paused. Choose another payment token.');
  if (settings.treasury !== treasury || mapping.denom !== LUNC || mapping.cw20_addr !== clunc ||
      !wrappers.wrappers.some(w => w.denom === LUNC && w.wrapper === mapper)) throw new Error('LUNC wrapper configuration changed');
  const payment = shipPayment(config, clunc, purchase, quote, 200, quote.valid_until);
  const net = payment.msg.send.amount;
  const gross = wrapAmount(net, settings.fee_wrap_bps);
  const wrap = instruction(treasury, { wrap_deposit_with_minimum: { minimum_receive: net } });
  wrap.funds.push({ denom: LUNC, amount: gross });
  return { ...quote, native: { wallet, gross, net, feeBps: settings.fee_wrap_bps, instructions: [wrap, payment] } };
}
