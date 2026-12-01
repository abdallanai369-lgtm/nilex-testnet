#!/usr/bin/env node
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startNode } = require('../src/node');
const { runMiner } = require('../src/miner');
const { newWallet, signTx } = require('../src/wallet');
const { ADDR_RE, PARAMS } = require('../src/chain');

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 ? args[i + 1] : d; };
const WALLET = opt('wallet', path.join(os.homedir(), '.nilex', 'wallet.json'));
const NODE = opt('node', 'http://127.0.0.1:8645');
const toUnits = (s) => { if (!/^\d+(\.\d{1,8})?$/.test(s)) throw new Error('bad amount: ' + s); return Math.round(parseFloat(s) * PARAMS.unit); };
const fmt = (n) => (n / PARAMS.unit).toFixed(8).replace(/\.?0+$/, '') || '0';
const loadWallet = () => { if (!fs.existsSync(WALLET)) throw new Error('no wallet at ' + WALLET + ', run: nilex wallet-new'); return JSON.parse(fs.readFileSync(WALLET, 'utf8')); };
const get = (p) => fetch(NODE + p).then((r) => r.json());

(async () => {
  switch (cmd) {
    case 'node': {
      const peers = (opt('peers', '') || '').split(',').filter(Boolean);
      await startNode({ port: +opt('port', 8645), host: opt('host', '127.0.0.1'), dataDir: opt('data', path.join(os.homedir(), '.nilex', 'data')), peers });
      break;
    }
    case 'wallet-new': {
      if (fs.existsSync(WALLET)) throw new Error('wallet already exists at ' + WALLET + ' (not overwriting)');
      const w = newWallet();
      fs.mkdirSync(path.dirname(WALLET), { recursive: true });
      fs.writeFileSync(WALLET, JSON.stringify(w), { mode: 0o600 });
      console.log('New testnet wallet saved to', WALLET, '\nAddress:', w.address, '\nThe private key stays in that file on this machine. Never share it.');
      break;
    }
    case 'address': console.log(loadWallet().address); break;
    case 'balance': {
      const a = args[1] && ADDR_RE.test(args[1]) ? args[1] : loadWallet().address;
      const r = await get('/address/' + a);
      console.log(a, fmt(r.balance), PARAMS.symbol, '(nonce ' + r.nonce + ')');
      break;
    }
    case 'send': {
      const [, to, amt] = args;
      if (!ADDR_RE.test(to || '')) throw new Error('usage: nilex send <nlx1address> <amount> [--fee 0.0001]');
      const w = loadWallet();
      const r = await get('/address/' + w.address);
      const t = signTx(w, to, toUnits(amt), toUnits(opt('fee', '0.0001')), r.nonce + 1);
      const out = await fetch(NODE + '/tx', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(t) }).then((x) => x.json());
      console.log(out.ok ? 'sent, tx ' + out.id : 'rejected: ' + out.error);
      break;
    }
    case 'mine': {
      const address = args[1] && ADDR_RE.test(args[1]) ? args[1] : loadWallet().address;
      console.log('mining to', address, 'on', NODE);
      await runMiner({ node: NODE, address });
      break;
    }
    case 'status': console.log(JSON.stringify(await get('/status'), null, 2)); break;
    default:
      console.log(`NILEX testnet (no monetary value)
  nilex node [--port 8645] [--host 127.0.0.1] [--data DIR] [--peers http://a:8645,http://b:8645]
  nilex wallet-new [--wallet FILE]
  nilex address | balance [addr] | send <addr> <amount> [--fee 0.0001]
  nilex mine [address] [--node URL]
  nilex status [--node URL]`);
  }
})().catch((e) => { console.error('error:', e.message); process.exit(1); });
