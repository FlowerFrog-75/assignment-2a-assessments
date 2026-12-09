// Each student's wallet key: an Ed25519 key pair that signs what they share
// with an employer. The private half is encrypted with APP_SECRET, like 2FA keys.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import type { Types } from "mongoose";
import { UserModel } from "../db/models";
import { decryptSecret, encryptSecret } from "./secrets";

export type SignedStatement = {
  algorithm: "Ed25519";
  /** Base64 SPKI (DER), the form WebCrypto's importKey("spki") takes. */
  publicKey: string;
  fingerprint: string;
  statement: string;
  /** Base64 signature over the statement's UTF-8 bytes. */
  value: string;
};

/** First 16 bytes of the public key's SHA-256, in groups of four: easy to read out and compare. */
export function keyFingerprint(spkiBase64: string): string {
  const hex = createHash("sha256").update(Buffer.from(spkiBase64, "base64")).digest("hex").slice(0, 32);
  return hex.match(/.{4}/g)!.join(" ");
}

/** The student's key, created the first time it's needed. */
async function walletKey(studentId: Types.ObjectId) {
  // Naming the private key in the projection selects it, although it's hidden by default.
  const read = () => UserModel.findById(studentId, { "walletKey.publicKey": 1, "walletKey.privateKey": 1, "walletKey.fingerprint": 1 }).lean();
  let user = await read();
  if (!user) throw new Error("Student not found");
  if (!user.walletKey?.privateKey) {
    const pair = generateKeyPairSync("ed25519");
    const publicKey = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64");
    const privateKey = encryptSecret(pair.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"));
    // Only if there's still none, so two requests at once can't leave different keys.
    await UserModel.updateOne(
      { _id: studentId, "walletKey.privateKey": { $exists: false } },
      { $set: { walletKey: { publicKey, privateKey, fingerprint: keyFingerprint(publicKey), createdAt: new Date() } } },
    );
    user = await read();
  }
  const key = user?.walletKey;
  if (!key?.publicKey || !key.privateKey || !key.fingerprint) throw new Error("The wallet key couldn't be created");
  return { publicKey: key.publicKey, privateKey: key.privateKey, fingerprint: key.fingerprint };
}

/** Makes sure the student has a key, and returns its fingerprint. */
export async function ensureWalletKey(studentId: Types.ObjectId): Promise<string> {
  return (await walletKey(studentId)).fingerprint;
}

export async function signStatement(studentId: Types.ObjectId, statement: string): Promise<SignedStatement> {
  const key = await walletKey(studentId);
  const privateKey = createPrivateKey({ key: Buffer.from(decryptSecret(key.privateKey), "base64"), format: "der", type: "pkcs8" });
  return {
    algorithm: "Ed25519",
    publicKey: key.publicKey,
    fingerprint: key.fingerprint,
    statement,
    value: sign(null, Buffer.from(statement, "utf8"), privateKey).toString("base64"),
  };
}

/** Checks a signed statement. Used by tests; browsers check with WebCrypto. */
export function verifyStatement(signed: Pick<SignedStatement, "publicKey" | "statement" | "value">): boolean {
  const publicKey = createPublicKey({ key: Buffer.from(signed.publicKey, "base64"), format: "der", type: "spki" });
  return verify(null, Buffer.from(signed.statement, "utf8"), publicKey, Buffer.from(signed.value, "base64"));
}
