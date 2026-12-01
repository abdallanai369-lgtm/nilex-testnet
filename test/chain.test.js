'use strict';
const test = require('node:test');
const assert = require('node:assert');
const C = require('../src/chain');
const { newWallet, signTx } = require('../src/wallet');
const { mineBlock } = require('../src/miner');

// Easier target so tests run fast; only the test chain is affected because we mine with the real validation rules.
function mineOn(bc, miner, extra = {}) {
  const tpl = { ...bc.template(miner), ...extra };
  const b = mineBlock(tpl);
  return b;
}

test('genesis is deterministic', () => {
  assert.strictEqual(C.genesisBlock().hash, C.genesisBlock().hash);
  assert.strictEqual(new C.Blockchain().tip.height, 0);
});

test('mine a block, miner is paid the subsidy', () => {
  const bc = new C.Blockchain(); const w = newWallet();
  assert.strictEqual(bc.addBlock(mineOn(bc, w.address)), null);
  assert.strictEqual(bc.state.balance(w.address), 50 * 1e8);
  assert.strictEqual(bc.state.supply, 50 * 1e8);
});

test('rejects bad proof of work and tampered blocks', () => {
  const bc = new C.Blockchain(); const w = newWallet();
  const b = mineOn(bc, w.address);
  assert.match(bc.addBlock({ ...b, nonce: b.nonce + 1 }), /bad hash/);
  const b2 = { ...b, miner: newWallet().address };
  assert.ok(bc.addBlock(b2));
  const noWork = { ...bc.template(w.address), nonce: 0 }; noWork.hash = C.blockHash(noWork);
  const e = bc.addBlock(noWork);
  if (!C.meetsTarget(noWork.hash, noWork.target)) assert.match(e, /proof of work/);
});

test('transfer works, fee goes to miner, signatures and nonces enforced', () => {
  const bc = new C.Blockchain(); const a = newWallet(); const b = newWallet(); const m = newWallet();
  bc.addBlock(mineOn(bc, a.address));
  const t = signTx(a, b.address, 10 * 1e8, 1000, 1);
  assert.strictEqual(bc.addToMempool(t), null);
  assert.strictEqual(bc.addToMempool(t), 'already known');
  bc.addBlock(mineOn(bc, m.address));
  assert.strictEqual(bc.state.balance(b.address), 10 * 1e8);
  assert.strictEqual(bc.state.balance(a.address), 40 * 1e8 - 1000);
  assert.strictEqual(bc.state.balance(m.address), 50 * 1e8 + 1000);
  // replay and wrong nonce
  assert.ok(bc.addToMempool({ ...t }));
  assert.match(bc.addToMempool(signTx(a, b.address, 1, 0, 5)), /nonce/);
});

test('rejects forged signature, overspend, and stolen spend', () => {
  const bc = new C.Blockchain(); const a = newWallet(); const b = newWallet();
  bc.addBlock(mineOn(bc, a.address));
  const t = signTx(a, b.address, 1e8, 0, 1);
  assert.match(bc.addToMempool({ ...t, amount: 2e8 }), /signature/);
  assert.match(bc.addToMempool(signTx(a, b.address, 51 * 1e8, 0, 1)), /insufficient/);
  const thief = signTx(b, b.address, 1e8, 0, 1);
  assert.match(bc.addToMempool(thief), /insufficient/);
  assert.match(bc.addToMempool({ ...t, to: 'nlx1zz' }), /recipient/);
  assert.match(bc.addToMempool({ ...t, amount: -5 }), /amount|signature/);
});

test('block with a tx the sender cannot afford is rejected', () => {
  const bc = new C.Blockchain(); const a = newWallet(); const b = newWallet();
  bc.addBlock(mineOn(bc, a.address));
  const t = signTx(a, b.address, 999 * 1e8, 0, 1);
  const tpl = { ...bc.template(a.address), txs: [t], merkle: C.merkleRoot([C.txId(t)]) };
  assert.match(bc.addBlock(mineBlock(tpl)), /insufficient/);
});

test('longest-work chain wins a fork (reorg)', () => {
  const a = new C.Blockchain(); const b = new C.Blockchain(); const w1 = newWallet(); const w2 = newWallet();
  a.addBlock(mineOn(a, w1.address));
  for (let i = 0; i < 2; i++) b.addBlock(mineOn(b, w2.address));
  assert.strictEqual(a.tryReplace(b.chain), null);
  assert.strictEqual(a.tip.height, 2);
  assert.strictEqual(a.state.balance(w1.address), 0);
  assert.strictEqual(a.state.balance(w2.address), 100 * 1e8);
  assert.strictEqual(a.tryReplace(b.chain), 'not more work');
});

test('invalid candidate chain is refused', () => {
  const a = new C.Blockchain(); const b = new C.Blockchain(); const w = newWallet();
  for (let i = 0; i < 2; i++) b.addBlock(mineOn(b, w.address));
  const bad = b.chain.map((x) => ({ ...x })); bad[1].miner = newWallet().address;
  assert.ok(a.tryReplace(bad));
  assert.strictEqual(a.tip.height, 0);
});

test('reward halves and total supply is capped', () => {
  assert.strictEqual(C.subsidy(0), 50 * 1e8);
  assert.strictEqual(C.subsidy(210000), 25 * 1e8);
  assert.strictEqual(C.subsidy(210000 * 64), 0);
  let total = 0; for (let h = 0; h < 40; h++) total += C.subsidy(h * 210000) * 210000;
  assert.ok(total <= C.PARAMS.maxSupply);
});

test('difficulty retarget moves with block speed and is clamped', () => {
  const g = C.genesisBlock();
  const chain = [g];
  for (let i = 1; i < 20; i++) chain.push({ ...g, height: i, timestamp: g.timestamp + i * 1000, target: g.target }); // 1s blocks, too fast
  const t = C.nextTarget(chain);
  assert.ok(BigInt('0x' + t) < BigInt('0x' + g.target));
  assert.ok(BigInt('0x' + t) * 4n >= BigInt('0x' + g.target) - 8n);
  const slow = [g]; for (let i = 1; i < 20; i++) slow.push({ ...g, height: i, timestamp: g.timestamp + i * 1e7, target: '0000' + 'f'.repeat(60) });
  assert.ok(BigInt('0x' + C.nextTarget(slow)) <= C.PARAMS.powLimit);
});
