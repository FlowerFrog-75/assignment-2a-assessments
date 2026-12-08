// Read-only check that ledger balances and result fingerprints match each school's records.
// Exits 1 on any mismatch.
//
//   pnpm ledger:verify                        every school
//   pnpm ledger:verify --school riverside     one school
//   pnpm ledger:verify DSW-2026-AB-1234       one wallet (with --school)
//   pnpm ledger:verify --probe                also check Kanavoogle can't issue coins
import "./load-env";
import { parseArgs } from "node:util";
import { connectToDatabase, disconnectFromDatabase } from "../db/connect";
import { forEachSchool, tenantForSlug } from "../db/models";
import { platformTenant, withTenant, type SchoolTenant } from "../db/tenant";
import { getChainInfo } from "../ledger/explorer";
import { closeLedgerConnections, describeLedgerError } from "../ledger/gateway";
import { issueCoinsOnLedger } from "../ledger/skillcoin";
import { auditSchoolLedger } from "../platform/ledger-audit";

const color = (code: string) => (text: string | number) => `\x1b[${code}m${text}\x1b[0m`;
const [bold, dim, green, red, yellow] = ["1", "2", "32", "31", "33"].map(color);

const { values, positionals } = parseArgs({ options: { school: { type: "string" }, probe: { type: "boolean", default: false } }, allowPositionals: true });

async function checkSchool(tenant: SchoolTenant) {
  console.log(`\n${bold(tenant.name)} ${dim(`(${tenant.slug})`)}`);
  const audit = await auditSchoolLedger({ walletId: positionals[0]?.toUpperCase() });
  for (const w of audit.wallets) {
    const status = w.problems.length ? red("✗") : w.waiting ? yellow("…") : green("✓");
    console.log(`${status} ${w.name.padEnd(28)} ${dim(w.walletId)}  ${w.coins} coins${w.waiting ? yellow(`  (${w.waiting} event${w.waiting === 1 ? "" : "s"} not yet on the ledger)`) : ""}`);
    for (const p of w.problems) console.log(red(`  ✗ ${p}`));
  }
  if (audit.wallets.length === 0) console.log(dim("  No coins issued yet."));
  return audit;
}

async function main() {
  await connectToDatabase({ autoIndex: false });
  const info = await getChainInfo();
  console.log(`${bold("Ledger")}: ${info.height} blocks on channel skillschannel`);

  let problems = 0;
  let pending = 0;
  if (values.school) {
    const tenant = await withTenant(platformTenant(), () => tenantForSlug(values.school!, { activeOnly: false }));
    if (!tenant) throw new Error(`No school called "${values.school}"`);
    const audit = await withTenant(tenant, () => checkSchool(tenant));
    problems += audit.problems;
    pending += audit.pending;
  } else {
    for (const { tenant, result, error } of await withTenant(platformTenant(), () => forEachSchool(checkSchool))) {
      if (error) {
        problems += 1;
        console.log(red(`  ✗ ${tenant.slug}: ${describeLedgerError(error)}`));
      }
      problems += result?.problems ?? 0;
      pending += result?.pending ?? 0;
    }
  }

  if (values.probe) {
    console.log(`\n${bold("Probe")}: Kanavoogle tries to issue 500 coins (the smart contract must refuse)`);
    try {
      await issueCoinsOnLedger({ eventId: `probe-${Date.now()}`, walletId: "PROBE-0000", skill: "research", coins: 500, evidenceHash: "0".repeat(64) }, "kanavoogle");
      problems += 1;
      console.log(red("  ✗ The ledger accepted it. Check the chaincode and endorsement policy."));
    } catch (error) {
      console.log(green(`  ✓ Refused: ${describeLedgerError(error)}`));
    }
  }

  console.log(`\n${problems ? red(`${problems} problem${problems === 1 ? "" : "s"} found`) : green("Everything matches.")}${pending ? yellow(` ${pending} event(s) waiting to sync.`) : ""}`);
  if (problems) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(red(`\n${describeLedgerError(error)}`));
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeLedgerConnections();
    await disconnectFromDatabase();
  });
