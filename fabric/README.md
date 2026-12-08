# Fabric: the skill coin ledger

Skill coins are recorded on a Hyperledger Fabric 2.5 network run by the school and Kanavoogle. MongoDB holds the app's data. The ledger is the tamper-proof record of coins.

| Organisation | MSP ID | Runs | Can |
| --- | --- | --- | --- |
| Schools on this install | `SchoolMSP` | peer + chaincode | Issue and revoke coins, read. Every school shares this identity; wallet ID prefixes keep schools apart. |
| Kanavoogle | `KanavoogleMSP` | peer + chaincode | Co-endorse every transaction, read |
| Ordering service | `OrdererMSP` | orderer | Order transactions into blocks |

Every transaction needs both organisations to endorse it (`AND('SchoolMSP.peer','KanavoogleMSP.peer')`), so neither can write alone. The ledger stores wallet IDs, never names or emails.

## Quick start

Needs Docker, Node.js 22 and pnpm. The first run downloads about 1.5 GB of images.

```bash
pnpm fabric:up
pnpm fabric:status
```

When a teacher releases results, the app writes the coins to the ledger in the background and retries every 5 minutes if the network is down.

## Commands

| Command | What it does |
| --- | --- |
| `pnpm fabric:up` | First run: certificates, channel, chaincode. Later runs: start it again |
| `pnpm fabric:down` | Stop. The ledger is kept |
| `pnpm fabric:status` | Containers, block height, chaincode |
| `pnpm fabric:clean` | Delete the network, ledger and certificates. Then run `pnpm ledger:sync --resync` |
| `pnpm ledger:sync` | Send pending coins now |
| `pnpm ledger:verify` | Check balances and result hashes against the database (`--probe` also checks Kanavoogle can't issue) |

## How it works

The `skillcoin` chaincode (`chaincode/skillcoin`, TypeScript) runs as a service, one copy per organisation.

| Function | Who | What it does |
| --- | --- | --- |
| `IssueCoins(eventId, walletId, skill, coins, evidenceHash)` | School | Records coins. Refuses unknown skills, bad amounts and repeats |
| `RevokeCoins(eventId, revokesEventId, reason)` | School | Adds a revocation. The original stays |
| `GetWallet(walletId)` | anyone | Balance per skill and every entry |
| `GetEvent` / `GetEventHistory` | anyone | One entry and its write history |
| `VerifyEvidence(eventId, evidenceHash)` | anyone | Checks a result against the hash recorded at issue |

1. Releasing a result creates `walletevents` in MongoDB with `ledger.status: "pending"`.
2. The sync computes a SHA-256 of the result (answers, marks, skill scores, grade) and submits `IssueCoins` through the school's peer. The gateway collects Kanavoogle's endorsement and waits for the block.
3. The event is marked `committed` with its transaction ID and block number. Re-running is safe.

The app side is in `server/ledger`. A school admin's **Blockchain Check** page compares a student's coins and result fingerprints with the ledger. Kanavoogle's **Blockchain Check** does the same for every school, reading Kanavoogle's own copy, and recomputes the newest blocks' hashes to check the chain links.

## Files

| Path | Purpose |
| --- | --- |
| `network.sh` | Builds and runs the network (tools run in `hyperledger/fabric-tools`) |
| `docker-compose.yaml` | Orderer, two peers, two chaincode services |
| `config/` | Organisations, identities and channel policy |
| `chaincode/skillcoin/` | The chaincode and its Dockerfile |
| `organizations/`, `channel-artifacts/`, `packages/`, `.env` | Generated, gitignored. `organizations/` holds private keys: back it up |

## Settings (optional, in `.env.local`)

| Variable | Default |
| --- | --- |
| `FABRIC_SCHOOL_PEER_ENDPOINT` / `FABRIC_KANAVOOGLE_PEER_ENDPOINT` | `localhost:7051` / `localhost:9051` |
| `FABRIC_ORGANIZATIONS_DIR` | `fabric/organizations` |
| `FABRIC_CHANNEL` / `FABRIC_CHAINCODE` | `skillschannel` / `skillcoin` |
| `LEDGER_RETRY_MS` | 5 minutes |
| `LEDGER_SYNC` | `off` to sync only with `pnpm ledger:sync` |
| `FABRIC_BIND_IP` | `127.0.0.1` |

## Growing the network

This setup runs every school through one issuing organisation on one server. With more schools: each organisation runs its own nodes, identities come from Fabric CA instead of `cryptogen`, there are three or more orderers, TLS runs between peers and chaincode, keys live in a vault, and new schools join through a channel update and the chaincode's issuer list.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| `Found a partly created network` | `pnpm fabric:clean`, then `pnpm fabric:up` |
| "certificates not found" | Run `pnpm fabric:up` |
| Coins stuck on "Waiting" or "Failed" | `pnpm fabric:status`, then Admin → Skill Coins → **Retry blockchain sync** |
| Balances don't match after wiping the database | The ledger keeps every coin. On a test install: `pnpm fabric:clean && pnpm fabric:up` |
| Everything "already on the ledger" after `fabric:clean` | `pnpm ledger:sync --resync` |
| Port 7051 or 9051 in use | Change the port mappings and `FABRIC_*_PEER_ENDPOINT` |
| Windows | Use WSL2 or Git Bash with Docker Desktop |
| Changed the chaincode | Development: `fabric:clean`, `fabric:up`, `ledger:sync --resync` |
| Image build can't reach npm | Build or pull `dsw/skillcoin-chaincode:1.0`, then `SKIP_CHAINCODE_BUILD=1 pnpm fabric:up` |
