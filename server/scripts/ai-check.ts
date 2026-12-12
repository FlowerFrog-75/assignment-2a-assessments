// pnpm ai:check (on a server: sudo dsw ai-check): sends two small requests to
// Claude with Kanavoogle's key (or --school <web name> for that school's key),
// built the same way as the question writer's and the reviewer's, and says in
// plain words whether they work. Costs a few cents.
import "./load-env";
import { parseArgs } from "node:util";
import { connectToDatabase, disconnectFromDatabase } from "../db/connect";
import { platformTenant, withTenant } from "../db/tenant";
import { tenantForSlug } from "../db/models";
import { authorParams, validatorParams } from "../ai/item-agent";
import { aiMode, aiModel, checkStop, claudeClient, describeAiError, validatorModel } from "../ai/provider";

async function step(label: string, run: () => Promise<unknown>) {
  try {
    await run();
    console.log(`  ok    ${label}`);
    return true;
  } catch (error) {
    console.log(`  FAIL  ${label}\n        ${describeAiError(error)}`);
    return false;
  }
}

const { values } = parseArgs({ options: { school: { type: "string" } } });
await connectToDatabase();
const tenant = values.school ? await withTenant(platformTenant(), () => tenantForSlug(values.school!.toLowerCase(), { activeOnly: false })) : platformTenant();
if (!tenant) {
  console.log(`No school called "${values.school}".`);
  process.exit(1);
}

const ok = await withTenant(tenant, async () => {
  if ((await aiMode()) !== "claude") {
    console.log("No Anthropic API key is set, so the AI assistant is off. Add one on Kanavoogle's System Status page, or run: sudo dsw set-ai-key");
    return false;
  }
  console.log(`Checking the AI assistant (model ${aiModel()}${validatorModel() !== aiModel() ? `, reviewer ${validatorModel()}` : ""})`);
  const client = await claudeClient();
  const writer = await step("Question writer", async () => {
    const response = await client.beta.messages.create(authorParams([{ role: "user", content: "This is a connection test. Reply with the single word OK and don't use any tools." }], 2000));
    checkStop(response);
  });
  const reviewer = await step("Reviewer", async () => {
    const response = await client.beta.messages.parse(validatorParams("This is a connection test. There are no questions to review: return an empty verdicts list.", 2000));
    checkStop(response);
  });
  console.log(writer && reviewer ? "The AI assistant works." : "The AI assistant isn't working. The reason is shown above.");
  return writer && reviewer;
});
await disconnectFromDatabase();
process.exit(ok ? 0 : 1);
