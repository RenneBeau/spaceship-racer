import { CosmWasmClient, SigningCosmWasmClient } from '@cosmjs/cosmwasm-stargate';
import { swapMessages } from './swaps.mjs';
import { LUNC, quoteLunc } from './native-lunc.mjs';
import { calculateFee, GasPrice } from '@cosmjs/stargate';
import { fromHex, toBase64 } from '@cosmjs/encoding';
import * as tx from './transactions.mjs';
import { appPath } from './paths.mjs';
import { boostKey, refundKey, groupRefundTicks } from '../../src/onchain/refunds.mjs';

// Only the dedicated columbus-5 keeper may receive native gas contributions.
// Cross-check the displayed recipient with the engine again before signing.
export const keeperAddress = 'terra1j7ps96vhu58t0p8fk2j3vspfqvl2emhv58377g';

export class Wallet {
  constructor(config) { this.config = config; this.address = ''; }
  async reader() {
    if (!this.readClient) {
      this.readClient = await CosmWasmClient.connect(this.config.rpc);
      if (await this.readClient.getChainId() !== this.config.chainId) throw new Error('RPC chain ID does not match this game');
    }
    return this.readClient;
  }
  async query(contract, msg) { return (await this.reader()).queryContractSmart(contract, msg); }
  session() {
    try { const value = JSON.parse(localStorage.getItem(`racer.wallet.${this.config.chainId}`) ?? 'null'); return value?.provider === 'keplr' ? value : null; } catch { return null; }
  }
  async connect(name = 'keplr', restoring = false) {
    if (name !== 'keplr') throw new Error('Connect using Keplr.');
    const provider = window[name];
    if (!provider) throw new Error('Open this page with Keplr available');
    if (this.config.alpha && this.config.chainId === 'spaceship-racer-alpha' && this.config.portalWalletAccess) {
      const response = await fetch(appPath('/wallet-access'), { method: 'POST' });
      if (!response.ok) throw new Error('Sign in to the hosting portal with an authorized alpha wallet again, then reconnect.');
      const access = await response.json();
      this.config.rpc = access.rpc; this.config.lcd = access.lcd;
      this.readClient?.disconnect(); this.readClient = null;
    }
    if ((!restoring || this.config.alpha) && this.config.chainId !== 'columbus-5' && provider.experimentalSuggestChain) {
      await provider.experimentalSuggestChain({ chainId: this.config.chainId, chainName: this.config.chainName, rpc: this.config.rpc, rest: this.config.lcd,
        bip44: { coinType: 330 }, bech32Config: { bech32PrefixAccAddr: 'terra', bech32PrefixAccPub: 'terrapub', bech32PrefixValAddr: 'terravaloper',
          bech32PrefixValPub: 'terravaloperpub', bech32PrefixConsAddr: 'terravalcons', bech32PrefixConsPub: 'terravalconspub' },
        currencies: [{ coinDenom: 'LUNC', coinMinimalDenom: 'uluna', coinDecimals: 6 }],
        feeCurrencies: [{ coinDenom: 'LUNC', coinMinimalDenom: 'uluna', coinDecimals: 6, gasPriceStep: { low: 28.325, average: 35, high: 42 } }],
        stakeCurrency: { coinDenom: 'LUNC', coinMinimalDenom: 'uluna', coinDecimals: 6 }, features: ['cosmwasm'] });
    }
    await provider.enable(this.config.chainId);
    this.signer = provider.getOfflineSignerAuto ? await provider.getOfflineSignerAuto(this.config.chainId) : provider.getOfflineSigner(this.config.chainId);
    const [account] = await this.signer.getAccounts(); if (!account) throw new Error('Wallet has no account');
    this.address = tx.terra(account.address);
    if (this.config.alpha && this.config.chainId === 'spaceship-racer-alpha') {
      const response = await fetch(`${this.config.faucet}/first-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: this.address }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? 'Alpha starter funding unavailable; reconnect to retry');
    }
    this.signing = await SigningCosmWasmClient.connectWithSigner(this.config.rpc, this.signer, {
      gasPrice: GasPrice.fromString(`${this.config.gasPrice}uluna`), broadcastPollIntervalMs: 500, broadcastTimeoutMs: 60000 });
    if (await this.signing.getChainId() !== this.config.chainId) throw new Error('Signing RPC chain mismatch');
    localStorage.setItem(`racer.wallet.${this.config.chainId}`, JSON.stringify({ provider: name, address: this.address }));
    return this.address;
  }
  disconnect(forget = true) {
    this.signing?.disconnect(); this.address = ''; this.signing = null; this.signer = null;
    if (forget) localStorage.removeItem(`racer.wallet.${this.config.chainId}`);
  }
  async execute(instructions, label, admin = false) {
    if (!this.signing || !this.address) throw new Error('Connect a wallet first');
    const [current] = await this.signer.getAccounts();
    if (current.address !== this.address) { this.disconnect(); throw new Error('Wallet account changed; reconnect'); }
    const pause = await this.query(this.config.contracts.pause, { state: {} });
    if (pause.paused && !admin) throw new Error('Game is paused');
    let nickname = '';
    try { nickname = JSON.parse(localStorage.getItem(`racer.pilot.${this.config.chainId}.${this.address}`) ?? 'null')?.nickname ?? ''; } catch {}
    const memo = `Spaceship Racer: ${label}${nickname ? ` | pilot:${toBase64(new TextEncoder().encode(nickname))}` : ''}`;
    let fee = 1.3;
    const deposit = instructions[0].funds?.find(coin => coin.denom === LUNC);
    if (deposit) {
      // The payment and gas use the same balance. Reuse this simulation for signing.
      const messages = instructions.map(({ contractAddress, msg, funds }) => ({
        typeUrl: '/cosmwasm.wasm.v1.MsgExecuteContract',
        value: { sender: current.address, contract: contractAddress, msg: new TextEncoder().encode(JSON.stringify(msg)), funds },
      }));
      fee = await this.estimate(current.address, messages, memo, BigInt(deposit.amount));
    }
    if (this.address !== current.address) throw new Error('Wallet changed. Review the transaction again.');
    const result = await this.signing.executeMultiple(current.address, instructions, fee, memo);
    if (Number(result.code ?? 0) !== 0) throw new Error(result.rawLog ?? 'Transaction failed');
    return result;
  }
  async estimate(address, messages, memo, deposit = 0n) {
    if (!address || address !== this.address || !this.signing) throw new Error('Connect your wallet first');
    const balance = BigInt((await this.signing.getBalance(address, LUNC)).amount);
    if (balance <= deposit) throw new Error(deposit ? `Insufficient LUNC. You need ${tx.display(deposit)} LUNC plus gas.` : 'You need LUNC for network gas.');
    const gas = await this.signing.simulate(address, messages, memo);
    const fee = calculateFee(Math.ceil(gas * 1.3), GasPrice.fromString(`${this.config.gasPrice}uluna`));
    const total = deposit + BigInt(fee.amount[0].amount);
    if (balance < total) throw new Error(`Insufficient LUNC. You need ${tx.display(total)} LUNC including estimated gas.`);
    return fee;
  }
  async prepareSwap(quote) {
    const memo = `Spaceship Racer: ${quote.from} to ${quote.to}`;
    const prepare = async route => {
      const messages = swapMessages(route);
      const fee = await this.estimate(route.wallet, messages, memo, route.from === 'LUNC' ? route.gross : 0n);
      return { messages, fee, memo, quote: route };
    };
    if (!quote.ordinary || quote.from !== 'LUNC') return prepare(quote);
    // Compare the same requested refill or the expected SRT per total LUNC
    // for a fixed budget. Either simulation may fail independently.
    const [match, direct] = await Promise.allSettled([prepare(quote), prepare(quote.ordinary)]);
    if (match.status === 'rejected') throw match.reason;
    if (direct.status === 'rejected') return match.value;
    const cost = p => p.quote.gross + BigInt(p.fee.amount[0].amount);
    const cheaper = quote.refill ? cost(direct.value) <= cost(match.value)
      : cost(direct.value) * quote.output <= cost(match.value) * quote.ordinary.output;
    return cheaper ? direct.value : match.value;
  }
  async confirmSwap({ messages, fee, memo, quote }) {
    const { wallet, deadline, height } = quote;
    if (!this.signing || !wallet || this.address !== wallet) throw new Error('Wallet changed. Refresh the quote.');
    const [account] = await this.signer.getAccounts();
    const [block, pause] = await Promise.all([(await this.reader()).getBlock(), this.query(this.config.contracts.pause, { state: {} })]);
    if (pause.paused) throw new Error('Game is paused');
    if (this.address !== wallet || account.address !== wallet) throw new Error('Wallet changed. Refresh the quote.');
    if (Date.parse(block.header.time) >= deadline * 1000 || block.header.height >= height + 20) throw new Error('Quote expired. Refresh the quote.');
    const result = await this.signing.signAndBroadcast(wallet, messages, fee, memo, BigInt(height + 20));
    if (result.code !== 0) throw new Error(result.rawLog || 'Swap failed');
    return result;
  }
  async checkShip(mode, ship, tier, token, sponsor, quote) {
    const address = this.address;
    const instructions = quote.native?.instructions ?? [tx.shipPayment(this.config, token, tx.purchase(mode, ship, tier, sponsor), quote, 200, quote.valid_until)];
    const messages = instructions.map(({ contractAddress, msg, funds }) => ({
      typeUrl: '/cosmwasm.wasm.v1.MsgExecuteContract',
      value: { sender: address, contract: contractAddress, msg: new TextEncoder().encode(JSON.stringify(msg)), funds },
    }));
    const fee = await this.estimate(address, messages, `Spaceship Racer: ${mode} ${ship}`, BigInt(quote.native?.gross ?? 0));
    return { instructions, address, fee };
  }
  async buyShip(mode, ship, tier, token, sponsor, bps, preview) {
    if (preview?.checked) {
      const checked = preview.checked;
      if (checked.address !== this.address) throw new Error('Wallet changed. Review the purchase again.');
      const block = await (await this.reader()).getBlock();
      if (Date.parse(block.header.time) >= preview.valid_until * 1000) throw new Error('Quote expired. Preview the price again.');
      return this.execute(checked.instructions, `${mode} ${ship}`);
    }
    if (token === LUNC) {
      // Use the exact deposit reviewed in the dialog, never a higher re-quote.
      if (preview?.native?.wallet !== this.address) throw new Error('Review the LUNC quote with your connected wallet.');
      const block = await (await this.reader()).getBlock();
      if (Date.parse(block.header.time) / 1000 >= preview.valid_until) throw new Error('LUNC quote expired. Preview the price again.');
      return this.execute(preview.native.instructions, `${mode} ${ship} with LUNC`);
    }
    const wanted = tx.purchase(mode, ship, tier, sponsor);
    const quote = await this.query(this.config.contracts.payments, { quote: { wallet: this.address, token, purchase: wanted } });
    const block = await (await this.reader()).getBlock();
    return this.execute([tx.shipPayment(this.config, token, wanted, quote, bps, Math.floor(Date.parse(block.header.time) / 1000) + 300)], `${mode} ${ship}`);
  }
  async quoteShip(mode, ship, tier, token, sponsor) {
    if (token === LUNC) return quoteLunc(this.config, this.query.bind(this), this.address, tx.purchase(mode, ship, tier, sponsor));
    return this.query(this.config.contracts.payments, { quote: { wallet: this.address, token, purchase: tx.purchase(mode, ship, tier, sponsor) } });
  }
  async fundKeeper(value) {
    const { chainId, contracts } = this.config;
    const { address, signing, signer } = this;
    if (!address || !signer || !signing) throw new Error('Connect Keplr first.');
    if (chainId !== 'columbus-5' || !contracts.liquidityEngine) throw new Error('Keeper funding unavailable on this network.');
    const amount = tx.units(value, 6);
    if (amount === '0') throw new Error('Enter an amount greater than zero.');
    if (address === keeperAddress) throw new Error('Choose a different sending wallet.');
    const [engine, pause] = await Promise.all([
      this.query(contracts.liquidityEngine, { status: {} }), this.query(contracts.pause, { state: {} }),
    ]);
    if (engine.config.keeper !== keeperAddress || engine.config.pause !== contracts.pause || engine.config.owner !== pause.owner) {
      throw new Error('Keeper configuration changed. Reload Treasury.');
    }
    if (pause.paused) throw new Error('Game is paused.');
    const messages = [{ typeUrl: '/cosmos.bank.v1beta1.MsgSend', value: {
      fromAddress: address, toAddress: keeperAddress, amount: [{ denom: LUNC, amount }],
    } }];
    const memo = 'Spaceship Racer: fund keeper gas';
    const fee = await this.estimate(address, messages, memo, BigInt(amount));
    const [account] = await signer.getAccounts();
    if (this.address !== address || account?.address !== address || this.signing !== signing) throw new Error('Wallet changed. Review the amount again.');
    const result = await signing.signAndBroadcast(address, messages, fee, memo);
    if (result.code !== 0) throw new Error(result.rawLog || 'Keeper transfer failed.');
    return result;
  }
  async provideSpaceUSD(value) {
    const { contracts, spaceusd, tokens } = this.config;
    const pool = contracts.backingRewards ?? contracts.rewards;
    const asset = tokens.find(token => token.address === spaceusd);
    const units = tx.units(value, asset.decimals);
    if (units === '0') throw new Error('Enter an amount greater than zero.');
    const address = this.address;
    const [treasury, rewards, balance] = await Promise.all([
      this.query(contracts.capitalTreasury, { config: {} }),
      this.query(pool, { state: {} }),
      this.query(spaceusd, { balance: { address } }),
    ]);
    if (treasury.reward_pool !== pool || rewards.spaceusd !== spaceusd || treasury.spaceusd !== spaceusd) {
      throw new Error('Reward pool configuration changed. Reload the Treasury page.');
    }
    if (rewards.paused) throw new Error('Reward funding is paused.');
    if (BigInt(units) > BigInt(balance.balance)) throw new Error(`Insufficient SpaceUSD. Your balance is ${tx.display(balance.balance, asset.decimals)} SpaceUSD.`);
    if (address !== this.address) throw new Error('Wallet changed. Review the amount again.');
    return this.execute([tx.send(spaceusd, pool, units, { fund: {} })], `provide ${tx.display(units, asset.decimals)} SpaceUSD to reward pool`);
  }
  async rewardClaims() {
    const sources = [...new Set([this.config.contracts.rewards, this.config.contracts.backingRewards].filter(Boolean))];
    const instructions = []; let spaceusd = 0n;
    for (const contract of sources) {
      const credit = await this.query(contract, { credit: { wallet: this.address } });
      spaceusd += BigInt(credit.spaceusd);
      if (BigInt(credit.spaceusd) > 0n || BigInt(credit.srt) > 0n) instructions.push(tx.instruction(contract, { claim: {} }));
    }
    return { instructions, spaceusd };
  }
  async claimRewards() {
    const { instructions } = await this.rewardClaims();
    if (!instructions.length) throw new Error('No rewards to claim');
    return this.execute(instructions, 'claim rewards');
  }
  async convertRewards(ship, value) {
    if (!this.config.contracts.reinvestment || !['racer', 'tank', 'fighter'].includes(ship)) throw new Error('Reward conversion unavailable');
    const { instructions, spaceusd } = await this.rewardClaims();
    const decimals = this.config.tokens.find(token => token.address === this.config.spaceusd)?.decimals ?? 6;
    const amount = BigInt(tx.units(value, decimals));
    if (amount <= 0n || amount > spaceusd) throw new Error('Choose an amount within your unclaimed SpaceUSD rewards');
    instructions.push(tx.send(this.config.spaceusd, this.config.contracts.reinvestment, amount.toString(), { invest: { ship } }));
    return this.execute(instructions, 'convert rewards to ship levels');
  }
  async boost(kind, count, maximumSrt = null) {
    const c = this.config.contracts;
    const [state, config] = await Promise.all([this.query(c.game, { state: {} }), this.query(c.game, { config: {} })]);
    let price = config.parameters.boost_price;
    if (kind === 'heal') {
      if (!config.healing?.enabled) throw new Error('Repair boost is not enabled');
      const player = await this.query(c.game, { player: { wallet: this.address } });
      if (player.race !== state.race || !player.tiers?.[1]) throw new Error('A tank is required in your current racing fleet.');
      const decimals = this.config.tokens.find(token => token.address === this.config.srt)?.decimals ?? 6;
      price = tx.units(maximumSrt, decimals); count = 1;
    }
    if (kind === 'rocket') {
      const player = await this.query(c.game, { player: { wallet: this.address } });
      if (player.ships[2].hp === '0') throw new Error('An active fighter is required');
      price = await rocketPrice((address, msg) => this.query(address, msg), c.game, this.address);
    }
    return this.execute([tx.boost(this.config, kind, count, state.race, price)], `${kind} boost`);
  }
  async recruit(count) {
    count = tx.number(count, 10); if (![1, 10].includes(count)) throw new Error('Choose one or ten pulls');
    const address = this.address, { recruitment } = this.config.contracts;
    if (this.config.chainId === 'columbus-5') {
      // A stale tab or missing receipt must not make a pending draw look unpaid.
      let after = null;
      for (;;) {
        const jobs = await this.query(recruitment, { jobs: { wallet: address, start_after: after, limit: 50 } });
        if (jobs.some(job => !job.completed)) throw new Error('You have a pending draw. Open NFT inventory to draw your commander before paying again.');
        if (jobs.length < 50) break;
        after = jobs.at(-1).id;
      }
    }
    const cfg = await this.query(recruitment, { config: {} });
    if (this.address !== address || cfg.srt !== this.config.srt) throw new Error('Wallet or payment token changed. Refresh your inventory.');
    return this.execute([tx.send(cfg.srt, recruitment, (BigInt(cfg.pull_price) * BigInt(count)).toString(), { count })], 'recruit commanders');
  }
  async finishDraws(ids) {
    const { recruitment, randomness } = this.config.contracts;
    const address = this.address;
    if (!address || !ids.length || ids.length > 2 || new Set(ids).size !== ids.length) throw new Error('Choose one or two pending draws.');
    const settings = await this.query(recruitment, { config: {} });
    if (settings.randomness !== randomness || settings.collection !== this.config.contracts.commanderCollection) throw new Error('Commander contracts changed. Reload your inventory.');
    const messages = [];
    for (const id of ids) {
      if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid draw number');
      const job = await this.query(recruitment, { job: { id } });
      if (job.id !== id || job.wallet !== address) throw new Error('This draw belongs to another wallet.');
      if (job.completed) throw new Error(`Draw #${id} is already delivered. Refresh your inventory.`);
      messages.push(...await this.deliveryMessages(recruitment, randomness, id));
    }
    if (address !== this.address) throw new Error('Wallet changed. Reopen your inventory.');
    return this.execute(messages, `finish commander draws ${ids.join(', ')}`);
  }
  async recoverBoosts() {
    if (!this.address) throw new Error('Connect your wallet first');
    const response = await fetch(appPath(`/api/wallet/${encodeURIComponent(this.address)}/refunds`));
    const discovered = await response.json();
    if (!response.ok) throw new Error(discovered.error ?? 'Could not discover refunds');
    const reader = await this.reader();
    const allowed = new Set([this.config.contracts.game, ...(this.config.previousGames ?? [])]);
    const raw = async (contract, key) => { const bytes = await reader.queryContractRaw(contract, key); return bytes?.length ? JSON.parse(new TextDecoder().decode(bytes)) : null; };
    // The indexer discovers keys; verify eligibility and amounts onchain before
    // presenting a single atomic multi-message transaction to the wallet.
    const entries = new Map(); const credits = new Map(); let total = 0n;
    for (const contract of allowed) { const amount = BigInt(await raw(contract, refundKey(this.address)) ?? '0'); credits.set(contract, amount); total += amount; entries.set(contract, []); }
    for (const group of discovered.claims) {
      const contract = group.contract ?? this.config.contracts.game;
      if (!allowed.has(contract)) throw new Error('Refund contract outside this deployment');
      if (!group.ticks.length) continue;
      const result = await this.query(contract, { result: { race: group.race } });
      for (const tick of group.ticks) {
        if (tick <= result.ticks) continue;
        const value = await raw(contract, boostKey(group.race, tick, this.address));
        if (value && BigInt(value.paid) > 0n) { entries.get(contract).push({ race: group.race, tick }); total += BigInt(value.paid); }
      }
    }
    if (total === 0n) throw new Error('No unused boosts to recover. Refunds become available when the race ends.');
    const instructions = [];
    for (const [contract, values] of entries) {
      const groups = groupRefundTicks(values);
      if (!groups.length && credits.get(contract) > 0n) groups.push({ race: 1, ticks: [] });
      instructions.push(...groups.map(group => tx.instruction(contract, { claim_refunds: group })));
    }
    return this.execute(instructions, 'recover all unused boosts');
  }
  async ownNft(collection, tokenId) {
    const owner = await this.query(collection, { owner_of: { token_id: tokenId } });
    if (owner.owner !== this.address) throw new Error('NFT must be unbound and owned by your connected wallet');
    return this.query(collection, { nft_info: { token_id: tokenId } });
  }
  async bind(collection, id) {
    const nft = await this.ownNft(collection, id);
    return this.execute([tx.bind(collection, id, this.config.contracts.equipment, nft.extension.kind)], 'bind NFT for next race');
  }
  async list(collection, id, token, price) {
    await this.ownNft(collection, id);
    const info = await this.query(token, { token_info: {} });
    return this.execute([tx.list(collection, id, this.config.contracts.marketplace, token, tx.units(price, info.decimals))], 'list NFT');
  }
  async buyListing(id) {
    const listing = await this.query(this.config.contracts.marketplace, { listing: { id: tx.number(id) } });
    if (listing.status !== 'active' || listing.seller === this.address) throw new Error('Listing unavailable or owned by you');
    return this.execute([tx.send(listing.payment_token, this.config.contracts.marketplace, listing.price, { listing_id: listing.id })], 'buy NFT');
  }
  async fuse(ids) {
    const collection = this.config.contracts.commanderCollection;
    const items = await Promise.all(ids.map(id => this.ownNft(collection, id)));
    if (items.some(item => item.extension.kind !== 'commander' || item.extension.rarity !== items[0].extension.rarity || item.extension.rarity === 'legendary')) throw new Error('Fusion needs five same-rarity, non-legendary commanders');
    return this.execute(tx.fusion(this.config, ids, await (await this.reader()).getHeight()), 'fuse five commanders');
  }
  async finalize(module, id) {
    if (!['skins', 'recruitment'].includes(module)) throw new Error('Unknown NFT module');
    id = tx.number(id);
    if (module === 'recruitment') return this.finishDraws([id]);
    const consumer = this.config.contracts.skins;
    const cfg = await this.query(consumer, { config: {} });
    return this.execute(await this.deliveryMessages(consumer, cfg.randomness, id), 'finalize NFT draw');
  }
  async deliveryMessages(consumer, randomness, id) {
    const request = await this.query(randomness, { request: { consumer, id } });
    const instructions = [];
    if (!request.randomness) {
      if (!Number.isSafeInteger(request.round) || request.round < 1) throw new Error('Invalid draw round');
      const response = await fetch(`https://api.drand.sh/52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971/public/${request.round}`, { signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error('The requested beacon is not available yet');
      const beacon = await response.json();
      if (beacon.round !== request.round || !/^[0-9a-f]{96}$/i.test(beacon.signature)) throw new Error('Invalid draw proof. Retry delivery later.');
      const signature = toBase64(fromHex(beacon.signature));
      instructions.push(tx.instruction(randomness, { submit: { consumer, id, signature } }));
    } else if (consumer === this.config.contracts.skins) {
      const preview = await this.query(consumer, { preview: { id } });
      if (preview.duplicate_owned) throw new Error(`You currently own selected skin ${preview.duplicate_owned.code}; the same draw must wait`);
    }
    instructions.push(tx.instruction(consumer, { fulfill: { id } }));
    return instructions;
  }
}
import { rocketPrice } from './rocket-price.mjs';
