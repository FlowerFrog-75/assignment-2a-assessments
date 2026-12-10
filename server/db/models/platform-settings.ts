import { Schema, type HydratedDocumentFromSchema, type InferSchemaType } from "../mongoose";
import { scopedModel } from "../tenant";

/** Installation-wide settings stored only in the platform database. */
const platformSettingsSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, default: "global" },
    /** Encrypted Anthropic API key. Never selected by default or returned by an API. */
    anthropicApiKey: { type: String, select: false },
  },
  { timestamps: true, collection: "platform_settings" },
);

export type PlatformSettings = InferSchemaType<typeof platformSettingsSchema>;
export type PlatformSettingsDocument = HydratedDocumentFromSchema<typeof platformSettingsSchema>;
export const PlatformSettingsModel = scopedModel("PlatformSettings", platformSettingsSchema, "platform");
