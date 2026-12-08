// pnpm db:indexes: creates missing indexes and removes stale ones, in the platform and every school.
import "./load-env";
import { connectToDatabase, disconnectFromDatabase } from "../db/connect";
import { listSchools } from "../db/models";
import { modelsFor, platformTenant, schoolTenant, withTenant, type Tenant } from "../db/tenant";

async function sync(tenant: Tenant) {
  console.log(`\n${tenant.dbName}`);
  for (const model of modelsFor(tenant)) {
    const dropped = await model.syncIndexes();
    const indexes = await model.listIndexes();
    const note = dropped.length > 0 ? `  (dropped stale: ${dropped.join(", ")})` : "";
    console.log(`  ${model.collection.collectionName.padEnd(20)} ${indexes.length} indexes${note}`);
  }
}

async function main() {
  await connectToDatabase({ autoIndex: false });
  await withTenant(platformTenant(), () => sync(platformTenant()));
  for (const school of await listSchools()) await sync(schoolTenant(school));
  console.log("\nDone.");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(disconnectFromDatabase);
