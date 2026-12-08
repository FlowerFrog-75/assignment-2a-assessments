import { Schema, Types, type InferSchemaType } from "../mongoose";
import mongoose from "../mongoose";
import { platformTenant, scopedModel, tenantContext, withTenant, baseDbName } from "../tenant";

/**
 * Every account's email and the school it belongs to (platform database). It keeps emails
 * unique across the whole installation, and lets one sign-in page find each person's school.
 */
const accountEmailSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    /** "platform" for Kanavoogle staff, otherwise the school's slug. */
    tenant: { type: String, required: true },
    user: { type: Schema.Types.ObjectId, required: true },
  },
  { timestamps: true, collection: "accountemails" },
);

export type AccountEmail = InferSchemaType<typeof accountEmailSchema>;
export const AccountEmailModel = scopedModel("AccountEmail", accountEmailSchema, "platform");

export class DuplicateEmailError extends Error {
  constructor() {
    super("That email is already used by another account on this system.");
    this.name = "DuplicateEmailError";
  }
}

export function tenantKey(): string {
  const tenant = tenantContext();
  if (!tenant) throw new Error("No tenant for this account");
  return tenant.kind === "platform" ? "platform" : tenant.slug;
}

function dbNameForKey(key: string) {
  return key === "platform" ? platformTenant().dbName : `${baseDbName()}_school_${key}`;
}

/** Claims `email` for this user, or throws DuplicateEmailError if another account has it. */
export async function reserveEmail(email: string, userId: Types.ObjectId): Promise<void> {
  const key = tenantKey();
  const address = email.trim().toLowerCase();
  await withTenant(platformTenant(), async () => {
    const existing = await AccountEmailModel.findOne({ email: address });
    if (existing && !(existing.tenant === key && existing.user.equals(userId))) {
      // A claim left behind by an account that was never saved can be taken over.
      const owner = await mongoose.connection.useDb(dbNameForKey(existing.tenant), { useCache: true }).collection("users").findOne({ _id: existing.user }, { projection: { _id: 1 } });
      if (owner) throw new DuplicateEmailError();
      await AccountEmailModel.deleteOne({ _id: existing._id });
    }
    await AccountEmailModel.deleteMany({ tenant: key, user: userId, email: { $ne: address } });
    try {
      await AccountEmailModel.updateOne({ email: address }, { $set: { tenant: key, user: userId } }, { upsert: true });
    } catch (error) {
      if ((error as { code?: number }).code === 11000) throw new DuplicateEmailError();
      throw error;
    }
  });
}

/** Where an email's account lives: "platform", a school slug, or null. */
export async function findAccountTenant(email: string): Promise<string | null> {
  const entry = await withTenant(platformTenant(), () => AccountEmailModel.findOne({ email: email.trim().toLowerCase() }).lean());
  return entry?.tenant ?? null;
}
