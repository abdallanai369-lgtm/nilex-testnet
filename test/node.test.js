'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { startNode } = require('../src/node');
const { newWallet, signTx } = require('../src/wallet');
const { mineBlock } = require('../src/miner');

const j = (u, o) => fetch(u, o).then((r) => r.json());
const mineVia = async (url, addr) => {
  const tpl = await j(`${url}/template?miner=${addr}`);
  return j(`${url}/block`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(mineBlock(tpl)) });
};
const until = async (f, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };

test('two nodes: mine, send, gossip, sync', async () => {
  const n1 = await startNode({ port: 0, quiet: true, syncMs: 300 });
  const u1 = `http://127.0.0.1:${n1.port}`;
  const n2 = await startNode({ port: 0, quiet: true, syncMs: 300, peers: [u1] });
  const u2 = `http://127.0.0.1:${n2.port}`;
  await j(u1 + '/peer', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: u2 }) });
  const a = newWallet(); const b = newWallet();
  assert.strictEqual((await mineVia(u1, a.address)).ok, true);
  assert.ok(await until(async () => (await j(u2 + '/status')).height === 1), 'node 2 got block 1');
  const t = signTx(a, b.address, 5 * 1e8, 1000, 1);
  assert.strictEqual((await j(u2 + '/tx', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(t) })).ok, true);
  assert.ok(await until(async () => (await j(u1 + '/mempool')).length === 1), 'tx gossiped to node 1');
  assert.strictEqual((await mineVia(u1, a.address)).ok, true);
  assert.ok(await until(async () => (await j(u2 + '/address/' + b.address)).balance === 5 * 1e8), 'recipient credited on node 2');
  const addr = await j(u1 + '/address/' + b.address);
  assert.strictEqual(addr.txs.length, 1);
  assert.strictEqual(addr.txs[0].status, 'confirmed');
  assert.strictEqual((await j(u1 + '/tx/' + t.id)).height, 2);
  const bad = await j(u1 + '/tx', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...t, amount: 1 }) });
  assert.strictEqual(bad.ok, false);
  const html = await fetch(u1 + '/').then((r) => r.text());
  assert.match(html, /NILEX/);
  n1.close(); n2.close();
});
