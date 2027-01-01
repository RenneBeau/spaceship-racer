import {
  QueryContractInfoRequest, QueryContractInfoResponse, QueryRawContractStateRequest, QueryRawContractStateResponse,
  QuerySmartContractStateRequest, QuerySmartContractStateResponse,
} from 'cosmjs-types/cosmwasm/wasm/v1/query';
import { QueryBalanceRequest, QueryBalanceResponse } from 'cosmjs-types/cosmos/bank/v1beta1/query';
import { QueryValidatorsRequest, QueryValidatorsResponse } from 'cosmjs-types/cosmos/staking/v1beta1/query';
import { bondStatusToJSON } from 'cosmjs-types/cosmos/staking/v1beta1/staking';
import { assessChainHealth } from './health.mjs';
export class ChainError extends Error {
  constructor(message, missing = false, transient = false) { super(message); this.transient = transient; this.missing = missing; this.status = missing ? 404 : 503; }
}
class Pool {
  active = 0; waiting = [];
  async run(fn) {
    if (this.active >= 8) await new Promise(resolve => this.waiting.push(resolve));
    else this.active++;
    try { return await fn(); } finally {
      const next = this.waiting.shift(); if (next) next(); else this.active--;
    }
  }
}
export class Chain {
  pool = new Pool(); cache = new Map(); lcdRetryAt = 0;
  constructor(config, fetcher = fetch) { this.config = config; this.fetch = fetcher; }
  async json(url, options = {}, timeout = 10000) {
    return this.pool.run(async () => {
      const response = await this.fetch(url, { ...options, signal: AbortSignal.timeout(timeout) });
      const reader = response.body.getReader(); const chunks = []; let length = 0;
      while (true) {
        const { value, done } = await reader.read(); if (done) break;
        length += value.byteLength;
        if (length > 8 * 1024 * 1024) { await reader.cancel(); throw new ChainError('Chain response too large'); }
        chunks.push(value);
      }
      let data;
      try { data = JSON.parse(Buffer.concat(chunks).toString()); } catch { throw new ChainError('Invalid chain response', false, true); }
      if (!response.ok || data.error || (data.code && !data.data)) {
        const message = String(data.message ?? data.error?.data ?? data.error?.message ?? response.statusText).slice(0, 500);
        const missing = /not found|does not exist/i.test(message);
        const transport = /height in the future|transport:|dial (?:tcp|unix)|connection refused|connection error|code = unavailable|deadline exceeded/i.test(message);
        const transient = transport || (!missing && (response.status === 429 || response.status >= 500) && !/query wasm contract failed/i.test(message));
        throw new ChainError(message, missing && !transport, transient);
      }
      return { data, headers: response.headers };
    });
  }
  async rpc(method, params = {}) {
    const { data } = await this.json(this.config.rpc, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    return data.result;
  }
  async tip() {
    const [result, info] = await Promise.all([this.rpc('status'), this.rpc('abci_info')]);
    if (result.node_info.network !== this.config.chainId) throw new ChainError('Chain ID does not match deployment');
    const consensusHeight = Number(result.sync_info.latest_block_height), applicationHeight = Number(info.response.last_block_height);
    const height = Math.min(consensusHeight, applicationHeight);
    if (![height, consensusHeight, applicationHeight].every(Number.isSafeInteger) || height < 1) throw new ChainError('Invalid chain height');
    if (height === consensusHeight) return { height, time: result.sync_info.latest_block_time, hash: result.sync_info.latest_block_hash, consensusHeight, applicationHeight };
    const block = await this.rpc('block', { height: String(height) });
    return { height, time: block.block.header.time, hash: block.block_id.hash, consensusHeight, applicationHeight };
  }
  async pinnedTip() {
    // A single page can request several views of the same block at once.
    if (!this.pendingTip) this.pendingTip = this.tip().finally(() => { this.pendingTip = null; });
    return this.pendingTip;
  }
  async health() {
    const at = await this.pinnedTip();
    if (!this.validatorHealth || Date.now() - this.validatorHealth.at > 5000) {
      const validators = await this.readWithFallback(
        async () => (await this.json(`${this.config.lcd}/cosmos/staking/v1beta1/validators?status=BOND_STATUS_BONDED&pagination.limit=200`, {}, 3000)).data.validators,
        async () => {
          const result = await this.protobuf('/cosmos.staking.v1beta1.Query/Validators', QueryValidatorsRequest, QueryValidatorsResponse,
            { status: 'BOND_STATUS_BONDED', pagination: { limit: 200n } }, at.height);
          return result.validators.map(v => ({ jailed: v.jailed, status: bondStatusToJSON(v.status) }));
        });
      if (!Array.isArray(validators)) throw new ChainError('Invalid validator health response');
      this.validatorHealth = { at: Date.now(), validators };
    }
    return { ...at, ...assessChainHealth(at, this.validatorHealth.validators) };
  }
  async readWithFallback(lcd, rpc) {
    // The LCD gateway can lose its internal gRPC connection while Comet RPC is healthy.
    // Bypass the failing gateway briefly so a whole fleet does not queue behind timeouts.
    if (Date.now() < this.lcdRetryAt) return rpc();
    try { return await lcd(); }
    catch (error) {
      if (!error.transient && error.name !== 'TimeoutError' && !(error instanceof TypeError && error.cause)) throw error;
      if (Date.now() >= this.lcdRetryAt) {
        console.warn('Chain LCD unavailable; using pinned RPC for 30 seconds:', error.message.slice(0, 180));
        this.lcdRetryAt = Date.now() + 30000;
      }
      return rpc();
    }
  }
  async lcd(path, height) {
    const { data, headers } = await this.json(`${this.config.lcd}${path}`, { headers: { 'x-cosmos-block-height': String(height) } }, 3000);
    if (headers.get('x-cosmos-block-height') !== String(height)) throw new ChainError('LCD did not honor pinned query height');
    return data;
  }
  async protobuf(path, Request, Response, args, height) {
    const data = Buffer.from(Request.encode(Request.fromPartial(args)).finish()).toString('hex');
    const { response } = await this.rpc('abci_query', { path, data, height: String(height), prove: false });
    if (Number(response.code ?? 0)) {
      const message = response.log ?? 'RPC query failed';
      throw new ChainError(message, /not found|does not exist/i.test(message));
    }
    if (Number(response.height) !== height) throw new ChainError('RPC did not honor pinned query height');
    return Response.decode(Buffer.from(response.value ?? '', 'base64'));
  }
  async creationHeight(address, height) {
    return this.readWithFallback(
      async () => Number((await this.lcd(`/cosmwasm/wasm/v1/contract/${address}`, height)).contract_info.created.block_height),
      async () => Number((await this.protobuf('/cosmwasm.wasm.v1.Query/ContractInfo', QueryContractInfoRequest, QueryContractInfoResponse,
        { address }, height)).contractInfo.created.blockHeight));
  }
  async balance(address, height) {
    return this.readWithFallback(
      () => this.lcd(`/cosmos/bank/v1beta1/balances/${address}/by_denom?denom=uluna`, height),
      () => this.protobuf('/cosmos.bank.v1beta1.Query/Balance', QueryBalanceRequest, QueryBalanceResponse, { address, denom: 'uluna' }, height));
  }
  async smart(contract, message, height, optional = false) {
    const key = `${height}:${contract}:${JSON.stringify(message)}`;
    try { return await this.cachedSmart(key, contract, message, height); }
    catch (error) { if (optional && error.missing) return null; throw error; }
  }
  async cachedSmart(key, contract, message, height) {
    if (this.cache.has(key)) return this.cache.get(key);
    const queryData = Buffer.from(JSON.stringify(message));
    const pending = this.readWithFallback(
      async () => (await this.lcd(`/cosmwasm/wasm/v1/contract/${contract}/smart/${encodeURIComponent(queryData.toString('base64'))}`, height)).data,
      async () => {
        const result = await this.protobuf('/cosmwasm.wasm.v1.Query/SmartContractState', QuerySmartContractStateRequest,
          QuerySmartContractStateResponse, { address: contract, queryData }, height);
        return JSON.parse(Buffer.from(result.data).toString());
      });
    this.cache.set(key, pending);
    if (this.cache.size > 2048) this.cache.delete(this.cache.keys().next().value);
    try { return await pending; } catch (error) { this.cache.delete(key); throw error; }
  }
  async raw(contract, key, height) {
    // Binary keys can contain '/' in base64. Some LCD gateways decode that into
    // another path segment and return Not Implemented; use pinned protobuf RPC.
    const result = await this.protobuf('/cosmwasm.wasm.v1.Query/RawContractState', QueryRawContractStateRequest,
      QueryRawContractStateResponse, { address: contract, queryData: key }, height);
    return result.data.length ? JSON.parse(Buffer.from(result.data).toString()) : null;
  }
}
