// pnpm ledger:sync             pending and failed events, every school
// pnpm ledger:sync --resync    every event, after `pnpm fabric:clean`
import "./load-env";
import { connectToDatabase, disconnectFromDatabase } from "../db/connect";
import { forEachSchool } from "../db/models";
import { platformTenant, withTenant } from "../db/tenant";
import { closeLedgerConnections, describeLedgerError } from "../ledger/gateway";
import { syncWalletEventsToLedger } from "../ledger/sync";

async function main() {
  await connectToDatabase({ autoIndex: false });
  const resync = process.argv.includes("--resync");
  console.log(resync ? "Re-sending every wallet event to the ledger..." : "Sending pending wallet events to the ledger...");
  let failed = 0;
  const results = await withTenant(platformTenant(), () =>
    forEachSchool(async (tenant) => {
      console.log(`\n${tenant.name} (${tenant.slug})`);
      return syncWalletEventsToLedger({ resync, onProgress: (line) => console.log(line) });
    }),
  );
  for (const { tenant, result, error } of results) {
    if (error) {
      failed += 1;
      console.log(`${tenant.slug}: ${describeLedgerError(error)}`);
      continue;
    }
    failed += result!.failed.length;
    console.log(`${tenant.slug}: committed ${result!.committed}, already on ledger ${result!.alreadyOnLedger}, failed ${result!.failed.length}`);
  }
  if (failed > 0) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(describeLedgerError(error));
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeLedgerConnections();
    await disconnectFromDatabase();
  });
