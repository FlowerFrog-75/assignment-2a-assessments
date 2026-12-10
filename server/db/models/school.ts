import { Schema, type HydratedDocumentFromSchema, type InferSchemaType } from "../mongoose";
import { scopedModel, tenantContext } from "../tenant";

/** One per installation. Its ledger identity is the SchoolMSP organisation in fabric/config. */
const schoolSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 200 },
    shortName: { type: String, trim: true, maxlength: 40 },
    address: { type: String, trim: true, maxlength: 300 },
    contactEmail: { type: String, trim: true, lowercase: true, maxlength: 254 },
    timezone: { type: String, default: "Australia/Brisbane", maxlength: 60 },
    academicYear: { type: Number, min: 2000, max: 2100 },
    term: { type: Number, min: 1, max: 4 },
    /** Prefix for new wallet IDs, e.g. "DSW" gives DSW-2026-JS-4821. */
    walletPrefix: { type: String, default: "DSW", uppercase: true, trim: true, match: /^[A-Z]{2,6}$/ },
    /** Staff sign-up code (encrypted with server/security/secrets.ts). Anyone with it can create a teacher account. */
    staffCode: { type: String, select: false },
    staffCodeEnabled: { type: Boolean, default: false },
    /** Let the AI suggest marks and draft feedback. Off by default. */
    aiMarkingEnabled: { type: Boolean, default: false },
    
    /** Determines which organisation supplies the Anthropic API key. */
    aiProvider: {
      type: String,
      enum: ["platform", "school"],
      default: "platform",
    },
    
    /** Encrypted Anthropic API key. Never returned by API responses. */
    anthropicApiKey: {
      type: String,
      select: false,
    },
    /** Explicitly selects which organisation pays for AI usage. */
    aiProvider: { type: String, enum: ["platform", "school"], default: "platform" },
    /** Encrypted Anthropic API key. Never selected by default or returned by an API. */
    anthropicApiKey: { type: String, select: false },
  },
  { timestamps: true, collection: "school" },
);

export type School = InferSchemaType<typeof schoolSchema>;
export type SchoolDocument = HydratedDocumentFromSchema<typeof schoolSchema>;
export const SchoolModel = scopedModel("School", schoolSchema, "school");

/** The current school's settings, or null before they exist. Only inside a school. */
export function currentSchool() {
  return SchoolModel.findOne().sort({ createdAt: 1 });
}

/** The current school's settings, or null on the platform (Kanavoogle) side. */
export async function currentSchoolOrNull() {
  return tenantContext()?.kind === "school" ? currentSchool() : null;
}
