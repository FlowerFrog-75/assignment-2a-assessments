// pnpm test:report (server: sudo dsw test): runs the four test suites one after another and
// prints a dated report with every check, ending in a summary. The pnpm command and dsw save
// the report to a file.
import { spawn } from "node:child_process";
import { execSync } from "node:child_process";
import { createRequire } from "node:module";

const SUITES = [
  { name: "School isolation", command: "pnpm test:isolation", file: "isolation-test.ts", args: ["--i-understand"] },
  { name: "AI question writer and marking helpers", command: "pnpm ai:smoke", file: "ai-smoke.ts", args: [] },
  { name: "End-to-end: questions, shuffled options, coins, blockchain, signed link", command: "pnpm test:e2e", file: "e2e-test.ts", args: ["--i-understand"] },
  { name: "Blockchain audit of every school", command: "pnpm ledger:verify", file: "ledger-verify.ts", args: [] },
];

const tsx = createRequire(import.meta.url).resolve("tsx/cli");
const stripColour = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "");

function version() {
  if (process.env.APP_VERSION && process.env.APP_VERSION !== "unknown") return process.env.APP_VERSION;
  try {
    return execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return "unknown";
  }
}

function runSuite(file: string, args: string[]): Promise<{ output: string; code: number }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [tsx, `server/scripts/${file}`, ...args], { stdio: ["ignore", "pipe", "pipe"], env: process.env });
    let output = "";
    const take = (chunk: Buffer) => {
      const text = stripColour(chunk.toString());
      output += text;
      process.stdout.write(text);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("close", (code) => resolve({ output, code: code ?? 1 }));
  });
}

const started = new Date();
console.log("Digital Skills Wallet: test report");
console.log(`Date:    ${started.toISOString().replace("T", " ").slice(0, 16)} UTC`);
console.log(`Version: ${version()}`);
console.log(`Where:   ${process.env.NODE_ENV === "production" ? "installed server" : "development machine"}`);

const summary: string[] = [];
let allPassed = true;
for (const suite of SUITES) {
  console.log(`\n==== ${suite.name} (${suite.command}) ====\n`);
  const { output, code } = await runSuite(suite.file, suite.args);
  const passed = (output.match(/^ {2}ok {2}/gm) ?? []).length;
  const failed = (output.match(/^ {2}FAIL /gm) ?? []).length;
  const ok = code === 0 && failed === 0;
  allPassed &&= ok;
  const counts = passed + failed > 0 ? `${passed}/${passed + failed} checks passed` : ok ? "no mismatches" : "problems found";
  summary.push(`${ok ? "PASSED" : "FAILED"}  ${suite.name}: ${counts}  (${suite.command})`);
}

console.log("\n==== Summary ====\n");
for (const line of summary) console.log(line);
console.log(`\n${allPassed ? "Every suite passed." : "Some checks failed. See the output above."} Took ${Math.round((Date.now() - started.getTime()) / 1000)} s.`);
process.exitCode = allPassed ? 0 : 1;
