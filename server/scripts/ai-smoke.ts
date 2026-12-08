// pnpm ai:smoke: runs the question generator and marking helpers against a
// scripted Claude client and the real database. No API key needed. Everything
// it saves is deleted at the end.
import "./load-env";
import { Types } from "mongoose";
import { connectToDatabase, disconnectFromDatabase } from "../db/connect";
import { AssessmentItemModel } from "../db/models";
import { dropTenantData, schoolTenant, withTenant } from "../db/tenant";
import { generateItems, type ClaudeClient } from "../ai/item-agent";
import { draftFeedback, suggestMarks } from "../ai/marking-agent";
import { AiError, checkStop, DEFAULT_MODEL, fallbackFor } from "../ai/provider";

delete process.env.AI_MODEL;
delete process.env.AI_VALIDATOR_MODEL;

let failures = 0;
function check(ok: unknown, label: string) {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${label}`);
  if (!ok) failures += 1;
}

const usage = { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const toolUse = (id: string, name: string, input: Record<string, unknown>) => ({ type: "tool_use", id, name, input });
const reply = (content: unknown[], stop_reason = "tool_use") => ({ content, stop_reason, stop_details: null, usage });

const MC = {
  skill: "critical-thinking",
  complexity: 2,
  type: "multiple_choice",
  prompt: "A poster says a new drink makes students smarter because a famous athlete drinks it. What is the main problem with this claim?",
  options: ["It relies on a celebrity, not evidence", "The poster is too colourful", "Athletes don't drink anything", "The drink is too expensive"],
  correctOption: "A",
  modelAnswer: "",
  rubric: "",
  points: 1,
};
const SR = {
  skill: "creativity",
  complexity: 3,
  type: "short_response",
  prompt: "Your class has a small budget to make the library more welcoming. Suggest one original idea and explain why it would work.",
  options: [],
  correctOption: "",
  modelAnswer: "Add a student-curated shelf that changes each month, so students see books their peers chose and feel ownership of the space.",
  rubric: "1 mark for an original, practical idea. 1 mark for a clear reason it would make the library more welcoming.",
  points: 2,
};
const SR_REVISED = { ...SR, prompt: "Your class has a small budget to make the school library more welcoming for Year 7 students. Suggest one original idea, and explain two reasons it would work.", rubric: "1 mark for an original, practical idea. 1 mark for each of two clear reasons (2 marks).", points: 3 };

/** A fake client that plays both agents' parts and records every request. */
function scriptedClient() {
  const requests: any[] = [];
  let validatorCalls = 0;
  const client = {
    beta: {
      messages: {
        create: async (params: any) => {
          requests.push(structuredClone(params));
          const first = String(params.messages[0].content);
          const turn = params.messages.filter((m: any) => m.role === "assistant").length;
          if (first.startsWith("These questions failed")) {
            return reply([{ type: "text", text: "Fixing it." }, toolUse("r1", "submit_item", SR_REVISED)]);
          }
          switch (turn) {
            case 0:
              return reply([toolUse("t1", "search_item_bank", { skill: "critical-thinking", complexity: 2 }), toolUse("t2", "search_item_bank", { skill: "creativity", complexity: 3 })]);
            case 1:
              return reply([toolUse("t3", "check_similarity", { prompt: MC.prompt })]);
            case 2:
              return reply([toolUse("t4", "submit_item", { ...MC, options: ["Same", "Same", "Different", "Other"] })]);
            default:
              return reply([toolUse("t5", "submit_item", MC), toolUse("t6", "submit_item", SR)]);
          }
        },
        parse: async (params: any) => {
          requests.push(params);
          validatorCalls += 1;
          const ok = { passed: true, answerKeyCorrect: true, singleBestAnswer: true, skillAlignment: "strong", complexityEstimate: 2, ageAppropriate: true, issues: [], suggestedFix: "" };
          const verdicts =
            validatorCalls === 1
              ? [{ index: 0, ...ok }, { index: 1, ...ok, passed: false, complexityEstimate: 2, issues: ["The marking guide asks for one reason but the question is complexity 3."], suggestedFix: "Ask for two reasons and mark each." }]
              : [{ index: 0, ...ok, complexityEstimate: 3 }];
          return { ...reply([], "end_turn"), parsed_output: { verdicts } };
        },
      },
    },
  };
  return { client: client as unknown as ClaudeClient, requests };
}

async function questionGenerator() {
  console.log("\nQuestion generator (scripted Claude)");
  const requestedBy = new Types.ObjectId();
  const steps: string[] = [];
  const { client, requests } = scriptedClient();
  try {
    const result = await generateItems({
      request: { subject: "AI smoke test", targets: [{ skill: "critical-thinking", complexity: 2, count: 1 }, { skill: "creativity", complexity: 3, count: 1 }], types: "mixed", yearLevel: 8 },
      requestedBy,
      log: (actor, text) => void steps.push(`${actor}: ${text}`),
      mode: "claude",
      client,
    });
    const author = requests.filter((r) => r.tools);
    check(author.every((r) => r.tool_choice?.type === "auto"), "author uses tool_choice auto");
    check(author.every((r) => r.tools.every((t: any) => t.strict === true)), "every tool is strict");
    check(requests.every((r) => r.model === DEFAULT_MODEL && r.fallbacks === "default" && r.betas?.includes("server-side-fallback-2026-07-01")), "refusal fallback sent with the default model");
    check(author.filter((r) => r.messages.length > 1).every((r) => r.messages.some((m: any) => m.role === "assistant" && Array.isArray(m.content) && m.content.some((b: any) => b.type === "tool_use"))), "assistant turns are sent back in full");
    const rejected = author[3]?.messages.at(-1)?.content?.find((b: any) => b.tool_use_id === "t4");
    check(rejected?.is_error === true && /identical/.test(rejected.content), "invalid draft is rejected with a reason");
    check(steps.some((s) => /^author: Read \d+ approved examples?/.test(s)), "item bank search is logged");
    check(steps.some((s) => s.startsWith("author: Checked a draft against")), "similarity check is logged");
    check(steps.some((s) => s.includes("Question 2 failed")), "validator failure is logged");
    check(steps.some((s) => s.includes("Revised question 2 now passes")), "revision passes on the second review");
    check(result.queued.length === 2 && result.drafts.length === 0, `2 questions queued for review (got ${result.queued.length} queued, ${result.drafts.length} drafts)`);
    check(result.usage.inputTokens > 0 && result.usage.outputTokens > 0, "token usage is counted");
    const saved = await AssessmentItemModel.find({ createdBy: requestedBy }).select("+answer").lean();
    check(saved.length === 2 && saved.every((i) => i.status === "pending_review" && i.source === "ai"), "saved as pending_review with source ai");
    check(saved.some((i) => i.prompt === SR_REVISED.prompt && i.points === 3), "the revised question replaced the failed one");
    check(saved.every((i) => i.generation?.validation?.passed === true && i.generation?.model === DEFAULT_MODEL), "review result and model are stored");
  } finally {
    await AssessmentItemModel.deleteMany({ createdBy: requestedBy });
  }
}

async function offlineGenerator() {
  console.log("\nQuestion generator (offline demo)");
  const requestedBy = new Types.ObjectId();
  const steps: string[] = [];
  try {
    const result = await generateItems({
      request: { subject: "AI smoke test", targets: [{ skill: "critical-thinking", complexity: 1, count: 2 }], types: "mixed" },
      requestedBy,
      log: (actor, text) => void steps.push(`${actor}: ${text}`),
      mode: "offline",
    }).catch((error) => {
      // The offline pool is small: a database that already used these questions gets a readable error instead.
      check(error instanceof AiError && /run out of questions/.test(error.message), "used-up offline pool gives a readable error");
      return null;
    });
    if (!result) return;
    check(result.model === "offline-demo", "labelled offline-demo");
    check(result.queued.length + result.drafts.length === 2, "2 questions saved");
    check(steps.some((s) => s.includes("failed")) && steps.some((s) => s.includes("Revised question 1")), "flawed first draft is caught and revised");
  } finally {
    await AssessmentItemModel.deleteMany({ createdBy: requestedBy });
  }
}

async function marking() {
  console.log("\nMarking suggestions and feedback (scripted Claude)");
  const sent: string[] = [];
  const client = {
    beta: {
      messages: {
        parse: async (params: any) => {
          sent.push(String(params.messages[0].content));
          if (params.system.startsWith("You draft a short feedback")) return { ...reply([], "end_turn"), parsed_output: { feedback: " You explained your reasoning clearly. Next, back each point with evidence. " } };
          return { ...reply([], "end_turn"), parsed_output: { suggestions: [{ itemId: "q1", points: 2.7, rationale: "Idea and one reason given.", confidence: "medium" }] } };
        },
      },
    },
  } as unknown as ClaudeClient;
  const base = { skill: "creativity", prompt: SR.prompt, modelAnswer: SR.modelAnswer, rubric: SR.rubric, maxPoints: 3 };
  const marks = await suggestMarks(
    [
      { ...base, itemId: "q1", answer: "A swap shelf where students leave a book and take one." },
      { ...base, itemId: "q2", answer: "Beanbags." },
      { ...base, itemId: "q3", answer: "   " },
    ],
    "claude",
    client,
  );
  const byId = new Map(marks.map((m) => [m.itemId, m]));
  check(byId.get("q1")?.points === 2.5, "marks are rounded to the nearest half and capped");
  check(byId.get("q2")?.confidence === "low", "a missing suggestion is flagged as low confidence");
  check(byId.get("q3")?.points === 0 && byId.get("q3")?.rationale === "No answer was written.", "blank answers get 0 without asking the AI");
  check(!sent[0].includes("q3"), "blank answers aren't sent");
  const feedback = await draftFeedback({ assessment: "Ideas", percent: 70, skills: [{ skill: "creativity", percent: 70 }], questions: [] }, "claude", client);
  check(feedback.startsWith("You explained"), "feedback draft is trimmed");
  const offline = await suggestMarks([{ ...base, itemId: "q1", answer: SR.modelAnswer }], "offline");
  check(offline[0]?.points > 0, "offline marking gives credit for the model answer");
}

function stops() {
  console.log("\nStop reasons and fallback");
  const throwsAi = (stop: string) => {
    try {
      checkStop({ stop_reason: stop, stop_details: { category: "test" } });
      return false;
    } catch (error) {
      return error instanceof AiError;
    }
  };
  const warn = console.warn;
  console.warn = () => undefined;
  check(throwsAi("refusal"), "a refusal becomes a readable error");
  console.warn = warn;
  check(throwsAi("max_tokens"), "a cut-off answer becomes a readable error");
  check(!throwsAi("end_turn"), "end_turn passes");
  check(Object.keys(fallbackFor("claude-haiku-5-5")).length === 0, "no fallback parameter for models that don't support it");
}

// A throwaway school database, dropped at the end.
const tenant = schoolTenant({ slug: `aismoke${Date.now().toString(36)}`.slice(0, 20), name: "AI smoke test" });
await connectToDatabase();
try {
  await withTenant(tenant, async () => {
    stops();
    await questionGenerator();
    await offlineGenerator();
    await marking();
  });
} finally {
  await dropTenantData(tenant).catch((error) => console.warn(`Couldn't remove the test database: ${error.message}`));
  await disconnectFromDatabase();
}
console.log(failures ? `\n${failures} check(s) failed.\n` : "\nAll checks passed.\n");
process.exitCode = failures ? 1 : 0;
