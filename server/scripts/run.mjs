// Runs a script from server/scripts for pnpm. In a normal checkout it runs here with tsx.
// On an installed server (deploy/.env exists, the app runs in Docker) it runs inside the app
// container instead, so `pnpm test:isolation` and the rest work there too.
// test-report.ts also saves its output to test-results/<date>.txt.
import { spawn } from "node:child_process";
import { accessSync, constants, createWriteStream, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const [script, ...args] = process.argv.slice(2);
const onServer = existsSync(join(root, "deploy", ".env"));
// Scripts that refuse to run on a production server unless told this is a test.
const testOnly = ["isolation-test.ts", "e2e-test.ts"];

let command;
let commandArgs;
if (onServer) {
  const inContainer = ["exec", "-T", "app", "node_modules/.bin/tsx", `server/scripts/${script}`, ...(testOnly.includes(script) ? ["--i-understand"] : []), ...args];
  const compose = ["compose", "-f", join(root, "deploy", "docker-compose.yml"), "--env-file", join(root, "deploy", ".env"), ...inContainer];
  const isRoot = process.getuid?.() === 0;
  command = isRoot ? "docker" : "sudo";
  commandArgs = isRoot ? compose : ["docker", ...compose];
  if (!isRoot) console.log("This is an installed server, so the script runs inside the app container. sudo may ask for your password.");
} else {
  const tsx = join(root, "node_modules", "tsx", "dist", "cli.mjs");
  if (!existsSync(tsx)) {
    console.error("Run pnpm install first.");
    process.exit(1);
  }
  command = process.execPath;
  commandArgs = [tsx, join("server", "scripts", script), ...args];
}

let report = null;
if (script === "test-report.ts") {
  const stamp = new Date().toISOString().slice(0, 16).replace("T", "-").replace(":", "");
  let dir = join(root, "test-results");
  try {
    mkdirSync(dir, { recursive: true });
    accessSync(dir, constants.W_OK);
  } catch {
    dir = join(homedir(), "dsw-test-results"); // /opt/dsw belongs to root on a server
    mkdirSync(dir, { recursive: true });
  }
  report = { path: join(dir, `${stamp}.txt`) };
  report.stream = createWriteStream(report.path);
}

const child = spawn(command, commandArgs, { cwd: root, stdio: ["inherit", report ? "pipe" : "inherit", report ? "pipe" : "inherit"] });
if (report) {
  const strip = (chunk) => chunk.toString().replace(/\x1b\[[0-9;]*m/g, "");
  child.stdout.on("data", (chunk) => (process.stdout.write(chunk), report.stream.write(strip(chunk))));
  child.stderr.on("data", (chunk) => (process.stderr.write(chunk), report.stream.write(strip(chunk))));
}
child.on("close", (code) => {
  if (report) {
    report.stream.end();
    console.log(`\nReport saved to ${report.path}`);
  }
  process.exit(code ?? 1);
});
