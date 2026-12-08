// Every school has its own MongoDB database; Kanavoogle's accounts live in a separate
// platform database. Models resolve the database from the request's tenant on every
// call, so a query can never reach another school's data by forgetting a filter.
import { AsyncLocalStorage } from "node:async_hooks";
import type { Model, Schema } from "mongoose";
import mongoose from "./mongoose";

export type PlatformTenant = { kind: "platform"; dbName: string };
export type SchoolTenant = { kind: "school"; dbName: string; slug: string; name: string };
export type Tenant = PlatformTenant | SchoolTenant;

const storage = new AsyncLocalStorage<Tenant>();

/** The database named in MONGODB_URI; platform and school databases are named after it. */
export function baseDbName(): string {
  try {
    const name = new URL(process.env.MONGODB_URI ?? "").pathname.replace(/^\//, "");
    if (name) return name;
  } catch {
    // Not a URL: fall through to the default.
  }
  return "digital_skills_wallet";
}

export const SLUG_PATTERN = /^[a-z][a-z0-9]{1,19}$/;

export function platformTenant(): PlatformTenant {
  return { kind: "platform", dbName: `${baseDbName()}_platform` };
}

export function schoolTenant(school: { slug: string; name: string }): SchoolTenant {
  if (!SLUG_PATTERN.test(school.slug)) throw new Error(`Invalid school slug "${school.slug}"`);
  return { kind: "school", dbName: `${baseDbName()}_school_${school.slug}`, slug: school.slug, name: school.name };
}

export function withTenant<T>(tenant: Tenant, fn: () => T): T {
  return storage.run(tenant, fn);
}

/** Sets the tenant for the rest of the current request (used by Express middleware). */
export function enterTenant(tenant: Tenant): void {
  storage.enterWith(tenant);
}

export function tenantContext(): Tenant | undefined {
  return storage.getStore();
}

export function currentSchoolTenant(): SchoolTenant {
  const tenant = storage.getStore();
  if (tenant?.kind !== "school") throw new Error("This needs a school to be selected");
  return tenant;
}

type Where = "school" | "platform" | "both";

const registered: { name: string; schema: Schema; where: Where }[] = [];
const typing = new mongoose.Mongoose();

function modelFor<M>(name: string, schema: Schema, tenant: Tenant): M {
  const db = mongoose.connection.useDb(tenant.dbName, { useCache: true });
  // Reuse the compiled model: compiling again would replace it (overwriteModels is on).
  return (db.models[name] ?? db.model(name, schema)) as M;
}

/**
 * A model whose every call goes to the current tenant's database. Throws when there is
 * no tenant, or when a school-only model is used outside a school (fails closed).
 */
export function scopedModel<TSchema extends Schema>(name: string, schema: TSchema, where: Where) {
  // Types only: compiled on a Mongoose instance that never connects, so it never builds indexes.
  const typed = typing.model(name, schema);
  type M = typeof typed;
  registered.push({ name, schema, where });
  const resolve = (): M => {
    const tenant = storage.getStore();
    if (!tenant) throw new Error(`${name}: no school selected (database access must run inside a tenant)`);
    if (where !== "both" && tenant.kind !== where) {
      throw new Error(`${name}: only available in ${where === "school" ? "a school" : "the platform database"}`);
    }
    return modelFor<M>(name, schema, tenant);
  };
  return new Proxy(typed, {
    get(_target, prop) {
      const model = resolve() as any;
      const value = Reflect.get(model, prop, model);
      return typeof value === "function" ? value.bind(model) : value;
    },
    construct(_target, args) {
      return Reflect.construct(resolve() as any, args);
    },
  });
}

/** Every model that belongs in this tenant's database. */
export function modelsFor(tenant: Tenant): Model<any>[] {
  return registered.filter((r) => r.where === "both" || r.where === tenant.kind).map((r) => modelFor<Model<any>>(r.name, r.schema, tenant));
}

/** Creates missing indexes for one tenant's database. */
export async function createIndexesFor(tenant: Tenant): Promise<void> {
  await Promise.all(modelsFor(tenant).map((model) => model.createIndexes()));
}

/** Deletes every collection in a tenant's database (the app's account can't drop whole databases). */
export async function dropTenantData(tenant: Tenant): Promise<void> {
  const db = mongoose.connection.useDb(tenant.dbName, { useCache: true }).db;
  if (!db) return;
  for (const { name } of await db.listCollections({}, { nameOnly: true }).toArray()) await db.dropCollection(name);
}
