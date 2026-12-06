// API server. In production (`pnpm start` or Docker) it also serves the built app from dist/.
import "./scripts/load-env";
import { existsSync } from "node:fs";
import path from "node:path";
import express from "express";
import mongoose from "./db/mongoose";
import { connectToDatabase } from "./db/connect";
import { allModels } from "./db/models";
import { apiErrorHandler, apiRouter } from "./api/router";
import { failInterruptedJobs } from "./api/ai";
import { startLedgerRetryLoop } from "./assessment/coins";
import { assertSecretsConfigured } from "./security/secrets";
import { announceSetupCodeIfNeeded } from "./api/signup";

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
  connectToDatabase().then(
    async () => {
      console.log("Connected to MongoDB");
      await announceSetupCodeIfNeeded().catch(() => undefined);
      const interrupted = await failInterruptedJobs().catch(() => 0);
      if (interrupted) console.log(`Marked ${interrupted} interrupted AI job${interrupted === 1 ? "" : "s"} as failed`);
      // Production doesn't build indexes automatically, and unique indexes enforce rules
      // such as one account per email. `pnpm db:indexes` also removes stale ones.
      if (process.env.NODE_ENV === "production") {
        await Promise.all(allModels.map((model) => model.createIndexes())).then(
          () => console.log("Indexes checked"),
          (error: Error) => console.error("Index creation failed:", error.message),
        );
      }
    },
    (error: Error) => console.warn(`MongoDB not reachable yet (${error.message}). The API will answer 503 until it is.`),
  );
  startLedgerRetryLoop();
});

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal} received, shutting down`);
  const force = setTimeout(() => process.exit(1), 10_000);
  force.unref();
  server.close();
  if (mongoose.connection.readyState === 1) {
    await failInterruptedJobs("The server was stopped while this was running. Try again.").catch(() => undefined);
    await mongoose.disconnect().catch(() => undefined);
  }
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
