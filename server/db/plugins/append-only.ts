import type { Query, Schema } from "../mongoose";

type AppendOnlyOptions = {
  /** Model name, used in error messages. */
  name: string;
  /**
   * Paths that may still change after insert (e.g. "ledger" for blockchain
   * sync status). Everything else is write-once.
   */
  mutablePaths?: string[];
};

/**
 * Deletes, replacements and updates outside `mutablePaths` throw. This guards
 * against app bugs, not attackers: the ledger and the audit hash chain do that.
 */
export function appendOnly(schema: Schema, { name, mutablePaths = [] }: AppendOnlyOptions): void {
  const isMutable = (path: string) =>
    mutablePaths.some((allowed) => path === allowed || path.startsWith(`${allowed}.`));

  const reject = (what: string): never => {
    throw new Error(`${name} is append-only: ${what} is not allowed`);
  };

  schema.pre("deleteOne", { document: true, query: true }, () => reject("deleting records"));
  schema.pre(["deleteMany", "findOneAndDelete"], () => reject("deleting records"));
  schema.pre(["replaceOne", "findOneAndReplace"], () => reject("replacing records"));

  schema.pre(["updateOne", "updateMany", "findOneAndUpdate"], function (this: Query<unknown, unknown>) {
    const update = this.getUpdate();
    if (!update) return;
    if (Array.isArray(update)) reject("a pipeline update");

    for (const [key, value] of Object.entries(update)) {
      if (!key.startsWith("$")) {
        if (!isMutable(key)) reject(`changing "${key}"`);
        continue;
      }
      if (key !== "$set" && key !== "$unset") reject(`the ${key} operator`);
      for (const path of Object.keys(value ?? {})) {
        if (!isMutable(path)) reject(`changing "${path}"`);
      }
    }
  });

  schema.pre("save", function () {
    if (this.isNew) return;
    const changed = this.modifiedPaths().filter((path) => !isMutable(path));
    if (changed.length > 0) reject(`changing ${changed.map((p) => `"${p}"`).join(", ")}`);
  });
}
