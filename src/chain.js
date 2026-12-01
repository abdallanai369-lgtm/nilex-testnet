'use strict';
// NILEX-testnet core: proof-of-work, account model, ECDSA P-256 signatures.
// TESTNET ONLY. No monetary value. See DISCLAIMER.md.
const crypto = require('crypto');

const PARAMS = {
  name: 'NILEX-testnet-1',
  symbol: 'tNLX',
  decimals: 8,
  unit: 1e8,
  blockTimeSec: 20,
  retargetEvery: 20,
  maxAdjust: 4,
  initialReward: 50 * 1e8,
  halvingEvery: 210000,
  maxSupply: 21000000 * 1e8,
  maxTxPerBlock: 500,
  maxFutureSec: 7200,
  genesisTimestamp: 1796112000000, // 2026-12-01T08:00:00Z, fixed so every node agrees
  genesisMessage: 'NILEX testnet. No monetary value. Not for sale.',
  powLimit: ((1n << 256n) - 1n) >> BigInt(process.env.NILEX_POW_BITS || 20), // easiest allowed target (default ~1M hashes); env override is for tests only
};

const sha256 = (d) => crypto.createHash('sha256').update(d).digest('hex');
const sha256d = (d) => sha256(Buffer.from(sha256(d), 'hex'));

function addressFromPubKey(spkiHex) {
  return 'nlx1' + sha256(Buffer.from(spkiHex, 'hex')).slice(0, 40);
}
const ADDR_RE = /^nlx1[0-9a-f]{40}$/;

function txPayload(t) { return JSON.stringify([t.from, t.to, t.amount, t.fee, t.nonce]); }
function txId(t) { return sha256(txPayload(t)); }

function verifyTxSignature(t) {
  try {
    const key = crypto.createPublicKey({ key: Buffer.from(t.from, 'hex'), format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails.namedCurve !== 'prime256v1') return false;
    return crypto.verify('sha256', Buffer.from(txPayload(t)), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(t.sig, 'hex'));
  } catch { return false; }
}

function checkTxShape(t) {
  if (!t || typeof t !== 'object') return 'not an object';
  if (typeof t.from !== 'string' || !/^[0-9a-f]{182}$/.test(t.from)) return 'bad sender key';
  if (typeof t.to !== 'string' || !ADDR_RE.test(t.to)) return 'bad recipient address';
  for (const k of ['amount', 'fee', 'nonce']) if (!Number.isSafeInteger(t[k]) || t[k] < 0) return 'bad ' + k;
  if (t.amount <= 0) return 'amount must be positive';
  if (t.amount > PARAMS.maxSupply || t.fee > PARAMS.maxSupply) return 'amount too large';
  if (typeof t.sig !== 'string' || !/^[0-9a-f]{128}$/.test(t.sig)) return 'bad signature format';
  if (!verifyTxSignature(t)) return 'signature does not verify';
  return null;
}

function merkleRoot(ids) {
  if (!ids.length) return sha256('');
  let level = ids.slice();
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(sha256(level[i] + (level[i + 1] || level[i])));
    level = next;
  }
  return level[0];
}

const targetToHex = (t) => t.toString(16).padStart(64, '0');
function headerString(b) {
  return [b.height, b.prevHash, b.timestamp, b.target, b.nonce, b.miner, b.merkle].join('|');
}
function blockHash(b) { return sha256d(headerString(b)); }
const meetsTarget = (hash, targetHex) => BigInt('0x' + hash) <= BigInt('0x' + targetHex);
const workOf = (targetHex) => (1n << 256n) / (BigInt('0x' + targetHex) + 1n);

function subsidy(height) {
  const halvings = Math.floor(height / PARAMS.halvingEvery);
  if (halvings >= 40) return 0;
  return Math.floor(PARAMS.initialReward / 2 ** halvings);
}

function genesisBlock() {
  const b = {
    height: 0, prevHash: '0'.repeat(64), timestamp: PARAMS.genesisTimestamp,
    target: targetToHex(PARAMS.powLimit), nonce: 0, miner: 'nlx1' + '0'.repeat(40),
    merkle: sha256(PARAMS.genesisMessage), txs: [], message: PARAMS.genesisMessage,
  };
  b.hash = blockHash(b); // genesis is fixed by rule, it is not mined
  return b;
}

function nextTarget(chain) {
  const last = chain[chain.length - 1];
  const h = last.height + 1;
  if (h % PARAMS.retargetEvery !== 0) return last.target;
  const first = chain[h - PARAMS.retargetEvery];
  let actual = (last.timestamp - first.timestamp) / 1000;
  const expected = PARAMS.blockTimeSec * (PARAMS.retargetEvery - 1);
  actual = Math.min(Math.max(actual, expected / PARAMS.maxAdjust), expected * PARAMS.maxAdjust);
  let t = BigInt('0x' + last.target) * BigInt(Math.round(actual * 1000)) / BigInt(Math.round(expected * 1000));
  if (t > PARAMS.powLimit) t = PARAMS.powLimit;
  if (t < 1n) t = 1n;
  return targetToHex(t);
}

class State {
  constructor() { this.balances = new Map(); this.nonces = new Map(); this.supply = 0; }
  clone() { const s = new State(); s.balances = new Map(this.balances); s.nonces = new Map(this.nonces); s.supply = this.supply; return s; }
  balance(a) { return this.balances.get(a) || 0; }
  nonce(a) { return this.nonces.get(a) || 0; }
}

// Applies a transaction to a state. Returns an error string or null.
function applyTx(state, t) {
  const err = checkTxShape(t);
  if (err) return err;
  const from = addressFromPubKey(t.from);
  if (t.nonce !== state.nonce(from) + 1) return 'bad nonce';
  if (state.balance(from) < t.amount + t.fee) return 'insufficient balance';
  state.balances.set(from, state.balance(from) - t.amount - t.fee);
  state.balances.set(t.to, state.balance(t.to) + t.amount);
  state.nonces.set(from, t.nonce);
  return null;
}

// Validates block against the chain it extends and applies it to state (mutates state).
function applyBlock(state, chain, b, now = Date.now()) {
  const prev = chain[chain.length - 1];
  if (b.height !== prev.height + 1) return 'bad height';
  if (b.prevHash !== prev.hash) return 'bad prevHash';
  if (b.target !== nextTarget(chain)) return 'bad target';
  if (!(b.timestamp > prev.timestamp)) return 'timestamp not after previous block';
  if (b.timestamp > now + PARAMS.maxFutureSec * 1000) return 'timestamp too far in future';
  if (!ADDR_RE.test(b.miner)) return 'bad miner address';
  if (!Array.isArray(b.txs) || b.txs.length > PARAMS.maxTxPerBlock) return 'bad tx list';
  if (b.merkle !== merkleRoot(b.txs.map(txId))) return 'bad merkle root';
  const h = blockHash(b);
  if (b.hash !== h) return 'bad hash';
  if (!meetsTarget(h, b.target)) return 'proof of work does not meet target';
  let fees = 0;
  const seen = new Set();
  for (const t of b.txs) {
    const id = txId(t);
    if (seen.has(id)) return 'duplicate tx';
    seen.add(id);
    const e = applyTx(state, t);
    if (e) return 'tx ' + id.slice(0, 8) + ': ' + e;
    fees += t.fee;
  }
  const reward = Math.min(subsidy(b.height), PARAMS.maxSupply - state.supply);
  state.balances.set(b.miner, state.balance(b.miner) + reward + fees);
  state.supply += reward;
  return null;
}

class Blockchain {
  constructor() {
    this.chain = [genesisBlock()];
    this.state = new State();
    this.work = workOf(this.chain[0].target);
    this.mempool = new Map();
    this.txIndex = new Map(); // txid -> height
  }
  get tip() { return this.chain[this.chain.length - 1]; }

  addBlock(b, now) {
    const st = this.state.clone();
    const e = applyBlock(st, this.chain, b, now);
    if (e) return e;
    this.chain.push(b); this.state = st; this.work += workOf(b.target);
    for (const t of b.txs) { const id = txId(t); this.txIndex.set(id, b.height); this.mempool.delete(id); }
    this.pruneMempool();
    return null;
  }

  // Validates a full candidate chain (starting with our genesis). Returns {state, work} or {error}.
  static validate(blocks, now) {
    const g = genesisBlock();
    if (!blocks.length || blocks[0].hash !== g.hash) return { error: 'different genesis' };
    const chain = [blocks[0]]; const state = new State(); let work = workOf(g.target);
    for (let i = 1; i < blocks.length; i++) {
      const e = applyBlock(state, chain, blocks[i], now);
      if (e) return { error: 'block ' + i + ': ' + e };
      chain.push(blocks[i]); work += workOf(blocks[i].target);
    }
    return { state, work, chain };
  }

  // Replace our chain if the candidate is valid and has strictly more cumulative work.
  tryReplace(blocks, now) {
    const r = Blockchain.validate(blocks, now);
    if (r.error) return r.error;
    if (r.work <= this.work) return 'not more work';
    this.chain = r.chain; this.state = r.state; this.work = r.work;
    this.txIndex = new Map();
    for (const b of this.chain) for (const t of b.txs) this.txIndex.set(txId(t), b.height);
    this.pruneMempool();
    return null;
  }

  pruneMempool() {
    const st = this.state.clone();
    const keep = [...this.mempool.values()].sort((a, b) => a.nonce - b.nonce);
    this.mempool = new Map();
    for (const t of keep) if (!applyTx(st, t)) this.mempool.set(txId(t), t);
  }

  addToMempool(t) {
    const id = txId(t);
    if (this.mempool.has(id) || this.txIndex.has(id)) return 'already known';
    if (this.mempool.size >= 5000) return 'mempool full';
    const from = (() => { try { return addressFromPubKey(t.from); } catch { return null; } })();
    // Validate against state plus this sender's pending txs.
    const st = this.state.clone();
    const pending = [...this.mempool.values()].filter((p) => p.from === t.from).sort((a, b) => a.nonce - b.nonce);
    for (const p of pending) applyTx(st, p);
    const e = applyTx(st, t);
    if (e) return e;
    this.mempool.set(id, t);
    return null;
  }

  template(minerAddr, now = Date.now()) {
    const st = this.state.clone();
    const txs = [];
    const cand = [...this.mempool.values()].sort((a, b) => b.fee - a.fee || a.nonce - b.nonce);
    let progress = true;
    const used = new Set();
    while (progress && txs.length < PARAMS.maxTxPerBlock) {
      progress = false;
      for (const t of cand) {
        const id = txId(t);
        if (used.has(id)) continue;
        const s2 = st.clone();
        if (!applyTx(s2, t)) { applyTx(st, t); txs.push(t); used.add(id); progress = true; if (txs.length >= PARAMS.maxTxPerBlock) break; }
      }
    }
    const ts = Math.max(now, this.tip.timestamp + 1);
    return {
      height: this.tip.height + 1, prevHash: this.tip.hash, timestamp: ts, target: nextTarget(this.chain),
      miner: minerAddr, merkle: merkleRoot(txs.map(txId)), txs, nonce: 0,
    };
  }
}

module.exports = {
  PARAMS, Blockchain, State, sha256, sha256d, addressFromPubKey, ADDR_RE, txPayload, txId, checkTxShape,
  merkleRoot, blockHash, headerString, meetsTarget, workOf, subsidy, genesisBlock, nextTarget, applyTx, applyBlock,
};
