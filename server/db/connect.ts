import type { ConnectOptions } from "mongoose";
import mongoose from "./mongoose";

type ConnectionCache = {
  conn: typeof mongoose | null;
  promise: Promise<typeof mongoose> | null;
};

// One connection pool per process, shared by every caller.
const globalCache = globalThis as typeof globalThis & { _mongooseCache?: ConnectionCache };
const cache = (globalCache._mongooseCache ??= { conn: null, promise: null });

/** Connects to MONGODB_URI, or returns the existing connection. `overrides` only apply on the first call. */
export async function connectToDatabase(overrides: ConnectOptions = {}): Promise<typeof mongoose> {
  if (cache.conn) return cache.conn;

  if (!cache.promise) {
    const uri = process.env.MONGODB_URI;
    if (!uri) {
      throw new Error(
        "MONGODB_URI is not set. Copy .env.example to .env.local and point it at your MongoDB server (see mongodb/README.md).",
      );
    }

    cache.promise = mongoose
      .connect(uri, {
        appName: "digital-skills-wallet",
        // Fail fast when the database is down instead of queueing queries.
        bufferCommands: false,
        serverSelectionTimeoutMS: 5_000,
        maxPoolSize: Number(process.env.MONGODB_MAX_POOL_SIZE ?? 10),
        // Production creates indexes once at start-up instead (server/index.ts).
        autoIndex: process.env.NODE_ENV !== "production",
        ...overrides,
      })
      .catch((error: unknown) => {
        cache.promise = null;
        throw error;
      });
  }

  cache.conn = await cache.promise;
  return cache.conn;
}

export async function disconnectFromDatabase(): Promise<void> {
  await mongoose.disconnect();
  cache.conn = null;
  cache.promise = null;
}
