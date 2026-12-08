// pnpm account:reset --email someone@school.edu.au
// Resets any account's password and 2FA (school staff, students or Kanavoogle), wherever it
// lives, and prints a temporary password. They choose a new one at next sign-in.
import "./load-env";
import { parseArgs } from "node:util";
import { connectToDatabase, disconnectFromDatabase } from "../db/connect";
import { appendAuditLog, findAccountTenant, tenantForSlug } from "../db/models";
import { platformTenant, withTenant } from "../db/tenant";
import { resetAccount } from "../platform/accounts";

const { values } = parseArgs({ options: { email: { type: "string" } } });

async function main() {
  if (!values.email) throw new Error("Usage: --email <email>");
  await connectToDatabase();
  const key = await findAccountTenant(values.email);
  if (!key) throw new Error(`No account with email ${values.email}`);
  const tenant = key === "platform" ? platformTenant() : await tenantForSlug(key, { activeOnly: false });
  if (!tenant) throw new Error(`The school for ${values.email} no longer exists`);
  const result = await withTenant(tenant, async () => {
    const reset = await resetAccount(values.email!);
    await appendAuditLog({ actorRole: "system", action: "user.password.reset", status: "success", details: { label: `Password and 2FA reset from the server: ${reset.firstName} ${reset.lastName}` } });
    return reset;
  });
  console.log(`Password and 2FA reset for ${result.firstName} ${result.lastName} (${values.email}).`);
  console.log(`Temporary password: ${result.temporaryPassword}`);
  console.log("They choose a new password, and staff set up 2FA again, at next sign-in.");
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(disconnectFromDatabase);
