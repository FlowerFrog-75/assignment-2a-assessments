# Security and privacy

How the Digital Skills Wallet tells its user groups apart, proves who they are, and protects what they share. It covers part 1 of the project brief (user groups, authentication, a public and private key method per group) and part 2 (evaluating privacy techniques for a blockchain platform).

## User groups

| Group | Who | Signs in with | Sees |
| --- | --- | --- | --- |
| Students | A school's students | Email and password (scrypt hash, lockout after repeated failures) | Their own results, wallet, consents and access log |
| Schools | Teachers and administrators | Password and an authenticator app (TOTP 2FA, required) | Their own school only: each school has its own database. Teachers see a student's individual results only with that student's consent |
| Local businesses | Employers, universities, programs | No account | Only the skills a student chose to share, through a link the student can turn off |
| Kanavoogle | Platform staff | Password and 2FA (required) | Every school's setup and the blockchain. Opening a student's record is logged where the student can see it |

## One key method per group

| Group | Key | Used for |
| --- | --- | --- |
| Students | Ed25519 key pair per student. The private half is encrypted at rest (AES-256-GCM, key derived from `APP_SECRET`) | Signs what the student shares. The employer's browser checks the signature with the public key (WebCrypto) and shows its fingerprint |
| Schools | X.509 certificate, ECDSA P-256, organisation `SchoolMSP` on Hyperledger Fabric | Endorses every coin issued or revoked |
| Kanavoogle | X.509 certificate, ECDSA P-256, organisation `KanavoogleMSP` | Co-endorses every coin. The policy `AND('SchoolMSP.peer','KanavoogleMSP.peer')` means neither side can write alone |
| Local businesses | None: they only verify | Check the student's signature, then the coins and result fingerprints on the ledger |

## Techniques we evaluated

| Technique | What it offers | Fit here | Decision |
| --- | --- | --- | --- |
| Anonymous (group) signatures, e.g. Fabric Idemix | Proves "a member of this school signed" without saying who | An employer needs to know whose skills these are, so anonymity works against the use case. Idemix in Fabric covers client identities only and adds key-management work | Not used. Wallet IDs on the ledger already keep names off-chain |
| Attribute-based encryption | Data readable only by holders of certain attributes (e.g. "employer") | Needs a trusted authority to issue attribute keys to every business, and revoking access is hard. Businesses have no accounts | Not used. The student picks what to share; the server shows only that, signed |
| Secure multi-party computation | Several parties compute a result without revealing their inputs | Each school computes its own results; no joint computation over private data is needed | Not used |
| Non-interactive zero-knowledge proofs | Prove a claim (e.g. "Critical Thinking is Proficient or above") without revealing the score | The strongest privacy for employers, but heavy to build and verify, and unfamiliar to the people who would rely on it | Future work: selective-disclosure credentials (for example BBS+ signatures) would let a student reveal a level without the score |
| Permissioned blockchain with multi-party endorsement (chosen) | Known organisations only; every write signed by both | Fits schools and an operator who must not be able to act alone | Used: Hyperledger Fabric 2.5 |
| Hash commitments (chosen) | A fingerprint on the ledger proves a record hasn't changed, without putting the record there | Keeps student data in the school's database and off the shared ledger | Used: SHA-256 of each released result |
| Digital signatures per student (chosen) | Anyone can check a statement came from the holder's key | Lets a business check a shared credential without an account | Used: Ed25519 |

## Other controls

- **Personal data:** the ledger stores wallet IDs, coin amounts and result fingerprints, never names or answers.
- **Schools kept apart:** each school has its own database. The isolation test (`pnpm test:isolation`) checks that no school can reach another's data.
- **Consent:** a student controls teacher access to their individual results and what each share link shows. Every view, allowed or refused, goes in an access log the student can read.
- **Tamper-evident records:** the audit log is hash-chained, and results are fingerprinted on the blockchain.
- **Secrets at rest:** 2FA secrets, sign-up codes, Anthropic API keys and students' private keys are encrypted with AES-256-GCM. Passwords are hashed with scrypt.
- **Web:** HTTPS only (Caddy, HSTS); session cookies are HttpOnly, Secure and SameSite=Strict, and last 12 hours. Every change needs an app header that blocks cross-site forgery. A strict Content-Security-Policy is set, and fonts are served locally so nothing loads from other sites.
- **AI:** written answers go to the AI provider without names, emails or wallet IDs, and only if the school turns AI marking on. Nothing the AI produces reaches students without a teacher's action.
- **Network:** only ports 80 and 443 are open. MongoDB and the Fabric peers listen on the server itself only.

## Limits

- Students' private keys are held by the server, encrypted, rather than on their own devices. This keeps the keys recoverable for students without technical knowledge, but the server must be trusted to sign only what the student chose.
- The brief also mentions spotting AI-written content in submitted files. The app avoids file submissions: students answer timed questions in the app, and teachers mark written answers against a guide.
