// pnpm ai:check (on a server: sudo dsw ai-check): sends two small requests to
// Claude with the server's key, built the same way as the question writer's
// and the reviewer's, and says in plain words whether they work. Costs a few cents.
import "./load-env";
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

if (await aiMode() !== "claude") {
  console.log("No Anthropic key is set, so the AI assistant is off. To turn it on: sudo dsw set-ai-key");
  process.exit(1);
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
process.exit(writer && reviewer ? 0 : 1);
