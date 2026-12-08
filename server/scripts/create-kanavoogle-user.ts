// pnpm kanavoogle:add --email ops@kanavoogle.com --first Sam --last Lee [--password-stdin]
// Creates a Kanavoogle staff account. Without --password-stdin it prints a temporary
// password; either way, 2FA is set up at first sign-in.
import "./load-env";
import { parseArgs } from "node:util";
import { connectToDatabase, disconnectFromDatabase } from "../db/connect";
import { createKanavoogleUser } from "../platform/accounts";

const { values } = parseArgs({
  options: { email: { type: "string" }, first: { type: "string" }, last: { type: "string" }, "password-stdin": { type: "boolean", default: false } },
});

async function readStdin(): Promise<string> {
  let data = "";
  for await (const chunk of process.stdin) data += chunk;
  return data.replace(/\r?\n$/, "");
}

async function main() {
  if (!values.email || !values.first || !values.last) throw new Error("Usage: --email <email> --first <first name> --last <last name> [--password-stdin]");
  const password = values["password-stdin"] ? await readStdin() : undefined;
  await connectToDatabase();
  const { temporaryPassword } = await createKanavoogleUser({ email: values.email, firstName: values.first, lastName: values.last, password });
  console.log(`Kanavoogle account created for ${values.email}.`);
  if (temporaryPassword) console.log(`Temporary password: ${temporaryPassword}`);
  console.log("At first sign-in they set up two-factor authentication with an authenticator app.");
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(disconnectFromDatabase);
