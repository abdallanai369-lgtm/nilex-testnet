'use strict';
const crypto = require('crypto');
const { addressFromPubKey, txPayload, txId } = require('./chain');

function newWallet() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('hex');
  return { publicKey: pub, privateKey: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('hex'), address: addressFromPubKey(pub) };
}
function signTx(wallet, to, amount, fee, nonce) {
  const t = { from: wallet.publicKey, to, amount, fee, nonce };
  const key = crypto.createPrivateKey({ key: Buffer.from(wallet.privateKey, 'hex'), format: 'der', type: 'pkcs8' });
  t.sig = crypto.sign('sha256', Buffer.from(txPayload(t)), { key, dsaEncoding: 'ieee-p1363' }).toString('hex');
  t.id = txId(t);
  return t;
}
module.exports = { newWallet, signTx };
