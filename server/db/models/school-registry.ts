import { Schema, type HydratedDocumentFromSchema, type InferSchemaType } from "../mongoose";
import { platformTenant, schoolTenant, scopedModel, withTenant, type SchoolTenant } from "../tenant";

/** The schools on this installation (platform database). Each has its own database. */
const schoolRegistrySchema = new Schema(
  {
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true, match: /^[a-z][a-z0-9]{1,19}$/ },
    name: { type: String, required: true, trim: true, maxlength: 200 },
    /** Wallet IDs start with this, so they stay unique across schools on the ledger. */
    walletPrefix: { type: String, required: true, unique: true, uppercase: true, trim: true, match: /^[A-Z]{2,6}$/ },
    status: { type: String, enum: ["active", "suspended"], default: "active" },
    createdBy: { type: Schema.Types.ObjectId },
  },
  { timestamps: true, collection: "schools" },
);

export type SchoolRegistryEntry = InferSchemaType<typeof schoolRegistrySchema>;
export type SchoolRegistryDocument = HydratedDocumentFromSchema<typeof schoolRegistrySchema>;
export const SchoolRegistryModel = scopedModel("SchoolRegistry", schoolRegistrySchema, "platform");

/** Every school, read from the platform database whatever the current tenant is. */
export function listSchools(filter: { activeOnly?: boolean } = {}) {
  return withTenant(platformTenant(), () =>
    SchoolRegistryModel.find(filter.activeOnly ? { status: "active" } : {}).sort({ name: 1 }).lean(),
  );
}

/** The tenant for a school slug, or null when there's no such school. */
export async function tenantForSlug(slug: string, { activeOnly = true } = {}): Promise<SchoolTenant | null> {
  if (!/^[a-z][a-z0-9]{1,19}$/.test(slug)) return null;
  const school = await withTenant(platformTenant(), () => SchoolRegistryModel.findOne({ slug }).lean());
  if (!school || (activeOnly && school.status !== "active")) return null;
  return schoolTenant(school);
}

/** Runs `fn` once inside each active school, one after another. */
export async function forEachSchool<T>(fn: (tenant: SchoolTenant) => Promise<T>): Promise<{ tenant: SchoolTenant; result?: T; error?: unknown }[]> {
  const out: { tenant: SchoolTenant; result?: T; error?: unknown }[] = [];
  for (const school of await listSchools({ activeOnly: true })) {
    const tenant = schoolTenant(school);
    try {
      out.push({ tenant, result: await withTenant(tenant, () => fn(tenant)) });
    } catch (error) {
      out.push({ tenant, error });
    }
  }
  return out;
}
