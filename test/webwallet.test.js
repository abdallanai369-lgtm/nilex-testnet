'use strict';
// The browser wallet signs with WebCrypto (ECDSA P-256, IEEE P1363). Node's WebCrypto follows the same API,
// so this checks that a transaction built the way web/wallet.html builds it is accepted by the chain rules.
const test = require('node:test');
const assert = require('node:assert');
const C = require('../src/chain');
const { mineBlock } = require('../src/miner');
const subtle = globalThis.crypto.subtle;
const hex = (b) => Buffer.from(b).toString('hex');

test('WebCrypto-signed transaction is valid', async () => {
  const k = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const spki = hex(await subtle.exportKey('spki', k.publicKey));
  const addr = 'nlx1' + hex(await subtle.digest('SHA-256', Buffer.from(spki, 'hex'))).slice(0, 40);
  assert.strictEqual(addr, C.addressFromPubKey(spki));
  const bc = new C.Blockchain();
  bc.addBlock(mineBlock(bc.template(addr)));
  const to = 'nlx1' + 'ab'.repeat(20);
  const t = { from: spki, to, amount: 1e8, fee: 1000, nonce: 1 };
  t.sig = hex(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, k.privateKey, new TextEncoder().encode(JSON.stringify([t.from, t.to, t.amount, t.fee, t.nonce]))));
  assert.strictEqual(bc.addToMempool(t), null);
});
