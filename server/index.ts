// API server. In production (`pnpm start` or Docker) it also serves the built app from dist/.
import "./scripts/load-env";
import { existsSync } from "node:fs";
import path from "node:path";
import express from "express";
import mongoose from "./db/mongoose";
import { connectToDatabase } from "./db/connect";
import { UserModel, forEachSchool, listSchools } from "./db/models";
import { createIndexesFor, platformTenant, schoolTenant, withTenant } from "./db/tenant";
import { apiErrorHandler, apiRouter } from "./api/router";
import { failInterruptedJobs } from "./api/ai";
import { startLedgerRetryLoop } from "./assessment/coins";
import { assertSecretsConfigured } from "./security/secrets";

assertSecretsConfigured();

const port = Number(process.env.API_PORT ?? 4000);
const app = express();
app.disable("x-powered-by");
// Behind Caddy/nginx, so audit logs and rate limits see the client's real IP.
if (process.env.TRUST_PROXY) app.set("trust proxy", Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  // Google Fonts for the design's typefaces; inline styles for React style props.
  res.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      "img-src 'self' data:",
      "connect-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join("; "),
  );
  if (req.secure) res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  if (req.path.startsWith("/api/")) res.setHeader("Cache-Control", "no-store");
  next();
});
app.use(express.json({ limit: "200kb" }));
app.use("/api", apiRouter, apiErrorHandler);

const dist = path.resolve("dist");
if (existsSync(path.join(dist, "index.html"))) {
  app.use(express.static(dist, { index: false }));
  app.get("/{*path}", (_req, res) => res.sendFile(path.join(dist, "index.html")));
}

// Log and keep serving: one failed background write shouldn't take the whole school offline.
process.on("unhandledRejection", (reason) => {
  console.error("[server] unhandled rejection:", reason instanceof Error ? reason.message : reason);
});

const server = app.listen(port, (error?: Error) => {
  if (error) {
    console.error(`Could not start on port ${port}: ${error.message}`);
    process.exit(1);
  }
  console.log(`API listening on http://localhost:${port}/api`);
  void startup();
});

/** Waits for MongoDB (it may start after the app), then runs the start-up tasks once. */
async function startup() {
  for (let attempt = 1; ; attempt++) {
    try {
      await connectToDatabase();
      break;
    } catch (error) {
      if (attempt === 1) console.warn(`MongoDB not reachable yet (${(error as Error).message}). Retrying every 5 seconds; the API answers 503 until then.`);
      await new Promise((resolve) => setTimeout(resolve, 5_000));
    }
  }
  console.log("Connected to MongoDB");
  await withTenant(platformTenant(), async () => {
    // Production doesn't build indexes automatically, and unique indexes enforce rules such as one account per email.
    if (process.env.NODE_ENV === "production") {
      try {
        await createIndexesFor(platformTenant());
        for (const school of await listSchools()) await createIndexesFor(schoolTenant(school));
        console.log("Indexes checked");
      } catch (error) {
        console.error("Index creation failed:", (error as Error).message);
      }
    }
    const results = await forEachSchool(() => failInterruptedJobs());
    const interrupted = results.reduce((total, r) => total + (r.result ?? 0), 0);
    if (interrupted) console.log(`Marked ${interrupted} interrupted AI job${interrupted === 1 ? "" : "s"} as failed`);
    if (!(await UserModel.exists({ role: "kanavoogle" }))) {
      console.log("No Kanavoogle account yet. On the server, run: sudo dsw add-kanavoogle-user");
    }
  }).catch((error) => console.error("[server] start-up tasks failed:", (error as Error).message));
  startLedgerRetryLoop();
}

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal} received, shutting down`);
  const force = setTimeout(() => process.exit(1), 10_000);
  force.unref();
  server.close();
  if (mongoose.connection.readyState === 1) {
    await withTenant(platformTenant(), () => forEachSchool(() => failInterruptedJobs("The server was stopped while this was running. Try again."))).catch(() => undefined);
    await mongoose.disconnect().catch(() => undefined);
  }
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
