'use strict';
// Proof-of-work miner. Fetches a block template from a node, searches for a nonce, submits the block.
const crypto = require('crypto');
const { headerString, meetsTarget } = require('./chain');

const sha256 = (b) => crypto.createHash('sha256').update(b).digest();

function mineBlock(tpl, { maxTries = Infinity, shouldStop = () => false } = {}) {
  const b = { ...tpl };
  const target = BigInt('0x' + tpl.target);
  for (let n = 0; n < maxTries; n++) {
    b.nonce = n;
    const h = sha256(sha256(Buffer.from(headerString(b)))).toString('hex');
    if (BigInt('0x' + h) <= target) { b.hash = h; return b; }
    if ((n & 0x3fff) === 0 && shouldStop()) return null;
  }
  return null;
}

async function runMiner({ node, address, log = console.log }) {
  let mined = 0;
  for (;;) {
    let tpl;
    try { tpl = await (await fetch(`${node}/template?miner=${address}`)).json(); }
    catch { log('node unreachable, retrying'); await new Promise((r) => setTimeout(r, 3000)); continue; }
    const started = Date.now();
    let lastCheck = started;
    let stale = false;
    const b = mineBlock(tpl, { shouldStop: () => { if (Date.now() - lastCheck > 2000) { lastCheck = Date.now(); stale = true; } return stale; } });
    if (!b) { await new Promise((r) => setTimeout(r, 0)); continue; }
    const r = await fetch(`${node}/block`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((x) => x.json()).catch((e) => ({ ok: false, error: e.message }));
    if (r.ok) { mined++; log(`mined block ${b.height} ${b.hash.slice(0, 16)}… in ${((Date.now() - started) / 1000).toFixed(1)}s (total ${mined})`); }
    else log(`block ${b.height} rejected: ${r.error}`);
  }
}
module.exports = { mineBlock, runMiner };
