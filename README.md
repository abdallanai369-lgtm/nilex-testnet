# NILEX testnet

A small, real proof-of-work blockchain written in plain Node.js with no dependencies: full node, miner, command line wallet, browser wallet and block explorer.

**Testnet only. tNLX has no monetary value, is not for sale and is not listed anywhere. Read [DISCLAIMER.md](DISCLAIMER.md).**

## What is in it

| Part | File |
| --- | --- |
| Consensus, validation, difficulty, rewards | `src/chain.js` |
| Full node: HTTP API, gossip, sync, saved chain | `src/node.js` |
| Miner (SHA-256 double hash proof of work) | `src/miner.js` |
| Wallet (ECDSA P-256 keys, signed transactions) | `src/wallet.js`, `web/wallet.html` |
| Block explorer | `web/index.html` |
| Command line | `bin/nilex.js` |
| Tests (12) | `test/` |

## Rules of the chain

- Account model. Address is `nlx1` plus 40 hex characters (SHA-256 of the public key). Each transaction has a nonce, so it cannot be replayed.
- Block time target 20 seconds. Difficulty retargets every 20 blocks, limited to a factor of 4 per step.
- Block reward 50 tNLX, halving every 210,000 blocks. Hard cap 21,000,000 tNLX. Fees go to the miner.
- The heaviest valid chain (most cumulative work) wins. Nodes re-validate every block and reorganise on a heavier fork.
- Genesis is fixed in the code. There is no premine and no pre-allocated balance.

## Run it

Needs Node 20 or newer.

```sh
node bin/nilex.js node                 # starts a node and explorer on http://127.0.0.1:8645
node bin/nilex.js wallet-new           # creates ~/.nilex/wallet.json (keep it private)
node bin/nilex.js mine                 # mines to your wallet address
node bin/nilex.js balance
node bin/nilex.js send nlx1... 1.5     # amount in tNLX, default fee 0.0001
```

Open `http://127.0.0.1:8645/` for the explorer and `/wallet` for the browser wallet. Join another node with `--peers http://host:8645`. By default a node listens on localhost only. Use `--host 0.0.0.0` to accept peers, and put it behind a firewall or HTTPS proxy that you control.

Tests: `npm test`.

## Limits

- Not audited. No network encryption between nodes. No peer scoring or DoS protection beyond size limits.
- The chain state is recomputed on a reorganisation, which is fine for a test network and slow for a large one.
- Pure JavaScript mining is slow on purpose of simplicity (about 200,000 hashes per second per core in our test).
- The browser wallet keeps its key in this browser's storage for the node's address. It is for test coins only.
