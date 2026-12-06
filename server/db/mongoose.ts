// Model files import Mongoose from here so these settings apply before any model is compiled.
import mongoose from "mongoose";

// `tsx watch` re-runs model files on change; replace the old model instead of throwing.
mongoose.set("overwriteModels", true);

export { Schema, model, Types } from "mongoose";
export type { HydratedDocumentFromSchema, InferSchemaType, Query } from "mongoose";
export default mongoose;
