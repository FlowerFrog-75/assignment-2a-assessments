import { randomBytes, randomInt, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";

// scrypt, with parameters from the OWASP Password Storage Cheat Sheet.
const PARAMS = { N: 2 ** 17, r: 8, p: 1 } as const;
const KEY_LENGTH = 64;
const MAX_MEMORY = 256 * 1024 * 1024;

function deriveKey(password: string, salt: Buffer, options: ScryptOptions, keyLength: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize("NFKC"), salt, keyLength, { ...options, maxmem: MAX_MEMORY }, (error, key) =>
      error ? reject(error) : resolve(key),
    );
  });
}

/** Returns a self-describing hash: "scrypt$N$r$p$<salt>$<hash>" (base64url). */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await deriveKey(password, salt, PARAMS, KEY_LENGTH);
  return ["scrypt", PARAMS.N, PARAMS.r, PARAMS.p, salt.toString("base64url"), key.toString("base64url")].join("$");
}

/** Constant-time check of a password against a hash from hashPassword(). */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, n, r, p, saltB64, keyB64] = stored.split("$");
  if (scheme !== "scrypt" || !saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, "base64url");
  const actual = await deriveKey(
    password,
    Buffer.from(saltB64, "base64url"),
    { N: Number(n), r: Number(r), p: Number(p) },
    expected.length,
  );
  return timingSafeEqual(actual, expected);
}

/** A readable temporary password, e.g. "plum-river-4821-kite". Shown to the admin once. */
const WORDS = "amber,anchor,apple,arrow,aspen,birch,breeze,brook,cedar,cliff,cloud,comet,coral,crane,delta,dune,ember,fern,field,flint,frost,grove,harbor,hazel,heron,island,ivory,jade,kite,lake,larch,lemon,lilac,maple,meadow,mesa,mint,moss,north,oak,ocean,olive,orbit,pearl,pine,plum,prairie,quartz,raven,reef,ridge,river,robin,sage,shore,slate,spruce,stone,summit,swift,thistle,tide,timber,valley,violet,willow,wren".split(",");
export function temporaryPassword(): string {
  const word = () => WORDS[randomInt(WORDS.length)];
  return `${word()}-${word()}-${randomInt(1000, 10000)}-${word()}`;
}
