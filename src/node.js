'use strict';
// NILEX testnet full node: HTTP API, gossip to peers, persistence, serves explorer + web wallet.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Blockchain, PARAMS, txId, ADDR_RE, blockHash, subsidy } = require('./chain');

const WEB = path.join(__dirname, '..', 'web');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };

function startNode({ port = 8645, host = '127.0.0.1', dataDir = null, peers = [], syncMs = 8000, quiet = false } = {}) {
  const bc = new Blockchain();
  const peerSet = new Set(peers.map((p) => p.replace(/\/$/, '')));
  const log = (...a) => { if (!quiet) console.log(new Date().toISOString(), ...a); };
  const file = dataDir ? path.join(dataDir, 'chain.json') : null;

  if (file && fs.existsSync(file)) {
    try {
      const blocks = JSON.parse(fs.readFileSync(file, 'utf8'));
      const e = bc.tryReplace(blocks);
      log(e ? 'saved chain ignored: ' + e : 'loaded chain, height ' + bc.tip.height);
    } catch (e) { log('could not read saved chain:', e.message); }
  }
  let saveTimer = null;
  const save = () => {
    if (!file || saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify(bc.chain));
      fs.renameSync(file + '.tmp', file);
    }, 500);
  };

  const post = (peer, p, body) => fetch(peer + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) }).catch(() => {});
  const gossip = (p, body, except) => { for (const peer of peerSet) if (peer !== except) post(peer, p, body); };

  const status = () => ({
    network: PARAMS.name, symbol: PARAMS.symbol, testnet: true,
    notice: 'Testnet. No monetary value. Not for sale.',
    height: bc.tip.height, tip: bc.tip.hash, work: bc.work.toString(), target: bc.tip.target,
    supply: bc.state.supply, maxSupply: PARAMS.maxSupply, reward: subsidy(bc.tip.height + 1),
    mempool: bc.mempool.size, peers: [...peerSet], blockTimeSec: PARAMS.blockTimeSec, decimals: PARAMS.decimals,
  });

  function submitBlock(b, from) {
    if (b.hash === bc.tip.hash || bc.chain[b.height]?.hash === b.hash) return 'already known';
    const e = bc.addBlock(b);
    if (!e) { log('block', b.height, b.hash.slice(0, 12), 'from', from || 'local'); save(); gossip('/block', b, from); }
    return e;
  }

  async function syncWith(peer) {
    try {
      const st = await (await fetch(peer + '/status', { signal: AbortSignal.timeout(5000) })).json();
      if (st.network !== PARAMS.name) return;
      if (BigInt(st.work) <= bc.work) return;
      const blocks = [];
      let from = 0;
      while (from <= st.height) {
        const part = await (await fetch(`${peer}/blocks?from=${from}&limit=500`, { signal: AbortSignal.timeout(15000) })).json();
        if (!part.length) break;
        blocks.push(...part); from += part.length;
      }
      const e = bc.tryReplace(blocks);
      if (!e) { log('synced to height', bc.tip.height, 'from', peer); save(); }
      else if (e !== 'not more work') log('sync from', peer, 'rejected:', e);
    } catch { /* peer unreachable */ }
  }
  const timer = setInterval(() => { for (const p of peerSet) syncWith(p); }, syncMs);
  timer.unref();
  for (const p of peerSet) syncWith(p);

  const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); res.end(JSON.stringify(obj)); };
  const readBody = (req) => new Promise((resolve, reject) => {
    let n = 0; const parts = [];
    req.on('data', (c) => { n += c.length; if (n > 2e6) { reject(new Error('too large')); req.destroy(); } else parts.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(parts).toString() || '{}')); } catch { reject(new Error('bad json')); } });
  });
  const publicTx = (t, height) => ({ ...t, id: txId(t), height, status: height === undefined ? 'pending' : 'confirmed' });

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;
    try {
      if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'GET,POST' }); return res.end(); }
      if (req.method === 'GET') {
        if (p === '/status') return json(res, 200, status());
        if (p === '/blocks') {
          const from = Math.max(0, parseInt(u.searchParams.get('from') || '0', 10) || 0);
          const limit = Math.min(500, Math.max(1, parseInt(u.searchParams.get('limit') || '50', 10) || 50));
          return json(res, 200, bc.chain.slice(from, from + limit));
        }
        if (p === '/recent') { const n = Math.min(50, parseInt(u.searchParams.get('n') || '15', 10) || 15); return json(res, 200, bc.chain.slice(-n).reverse().map((b) => ({ ...b, txs: b.txs.length }))); }
        let m;
        if ((m = p.match(/^\/block\/(\d+|[0-9a-f]{64})$/))) {
          const b = /^\d+$/.test(m[1]) ? bc.chain[+m[1]] : bc.chain.find((x) => x.hash === m[1]);
          return b ? json(res, 200, { ...b, txs: b.txs.map((t) => publicTx(t, b.height)) }) : json(res, 404, { error: 'block not found' });
        }
        if ((m = p.match(/^\/tx\/([0-9a-f]{64})$/))) {
          if (bc.mempool.has(m[1])) return json(res, 200, publicTx(bc.mempool.get(m[1])));
          const h = bc.txIndex.get(m[1]);
          if (h === undefined) return json(res, 404, { error: 'tx not found' });
          return json(res, 200, publicTx(bc.chain[h].txs.find((t) => txId(t) === m[1]), h));
        }
        if ((m = p.match(/^\/address\/(nlx1[0-9a-f]{40})$/))) {
          const a = m[1];
          const txs = [];
          for (let i = bc.chain.length - 1; i >= 0 && txs.length < 50; i--) for (const t of bc.chain[i].txs) {
            const from = require('./chain').addressFromPubKey(t.from);
            if (from === a || t.to === a) txs.push({ ...publicTx(t, i), fromAddress: from });
          }
          return json(res, 200, { address: a, balance: bc.state.balance(a), nonce: bc.state.nonce(a), txs: txs.slice(0, 50) });
        }
        if (p === '/mempool') return json(res, 200, [...bc.mempool.values()].map((t) => publicTx(t)));
        if (p === '/template') {
          const miner = u.searchParams.get('miner') || '';
          if (!ADDR_RE.test(miner)) return json(res, 400, { error: 'miner must be a valid nlx1 address' });
          return json(res, 200, bc.template(miner));
        }
        // static explorer + wallet
        const name = p === '/' ? 'index.html' : p === '/wallet' ? 'wallet.html' : p.slice(1);
        const fp = path.join(WEB, name);
        if (fp.startsWith(WEB + path.sep) && fs.existsSync(fp) && fs.statSync(fp).isFile()) {
          res.writeHead(200, { 'content-type': MIME[path.extname(fp)] || 'application/octet-stream' });
          return res.end(fs.readFileSync(fp));
        }
        return json(res, 404, { error: 'not found' });
      }
      if (req.method === 'POST') {
        const body = await readBody(req);
        const origin = req.headers['x-nilex-peer'] || null;
        if (p === '/tx') {
          const e = bc.addToMempool(body);
          if (e) return json(res, e === 'already known' ? 200 : 400, { ok: e === 'already known', error: e });
          gossip('/tx', body, origin);
          return json(res, 200, { ok: true, id: txId(body) });
        }
        if (p === '/block') {
          const e = submitBlock(body, origin);
          if (e && e !== 'already known') {
            // Possibly a longer fork we are missing: try syncing with peers.
            for (const peer of peerSet) syncWith(peer);
            return json(res, 400, { ok: false, error: e });
          }
          return json(res, 200, { ok: true });
        }
        if (p === '/peer') {
          const url = String(body.url || '').replace(/\/$/, '');
          if (!/^https?:\/\/[^\s]+$/.test(url) || peerSet.size >= 32) return json(res, 400, { error: 'bad peer' });
          peerSet.add(url); syncWith(url);
          return json(res, 200, { ok: true, peers: [...peerSet] });
        }
      }
      json(res, 404, { error: 'not found' });
    } catch (e) { json(res, 400, { error: e.message }); }
  });

  return new Promise((resolve) => server.listen(port, host, () => {
    log(`NILEX testnet node on http://${host}:${server.address().port}  (testnet, no monetary value)`);
    resolve({ server, bc, port: server.address().port, close: () => { clearInterval(timer); server.close(); server.closeAllConnections(); } });
  }));
}
module.exports = { startNode };
