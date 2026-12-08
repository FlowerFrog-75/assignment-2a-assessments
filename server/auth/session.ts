import { createHash, randomBytes } from "node:crypto";
import type { Types } from "mongoose";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { UserRole } from "../db/constants";
import { SessionModel, UserModel, tenantForSlug, tenantKey, type SessionDocument, type UserDocument } from "../db/models";
import { platformTenant, tenantContext, withTenant, type SchoolTenant, type Tenant } from "../db/tenant";
import { ApiError } from "../api/data";

const COOKIE = "dsw_session";
const SESSION_HOURS = 12;

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: { session: SessionDocument; user: UserDocument; tenant: Tenant };
      /** Set when a Kanavoogle user has opened a school (X-School header). */
      viewingSchool?: SchoolTenant;
    }
  }
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** The cookie holds "<platform or school slug>.<token>", so the session is looked up in the right database. */
function readSessionCookie(req: Request): { key: string; token: string } | null {
  const value = readCookie(req, COOKIE);
  const dot = value?.indexOf(".") ?? -1;
  if (!value || dot < 1) return null;
  return { key: value.slice(0, dot), token: value.slice(dot + 1) };
}

async function tenantForKey(key: string): Promise<Tenant | null> {
  return key === "platform" ? platformTenant() : tenantForSlug(key);
}

function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return undefined;
}

function setCookie(req: Request, res: Response, token: string, maxAgeSeconds: number) {
  const secure = req.secure || process.env.NODE_ENV === "production";
  res.append(
    "Set-Cookie",
    `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`,
  );
}

/** On by default in development; in production only with SAMPLE_SCHOOL=on. */
export function sampleModeEnabled(): boolean {
  const setting = process.env.SAMPLE_SCHOOL;
  if (setting) return setting === "on";
  return process.env.NODE_ENV !== "production";
}

export function isSampleUser(user: UserDocument): boolean {
  return Boolean(user.sample) && sampleModeEnabled();
}

/** Staff must use 2FA. Everyone must replace a temporary password. */
export function setupRequired(user: UserDocument): boolean {
  if (isSampleUser(user)) return false;
  return Boolean(user.mustChangePassword) || (user.role !== "student" && !user.twoFactor?.enabled);
}

/** Starts a new session (replacing any current one) and sets the cookie. Call inside the user's tenant. */
export async function startSession(req: Request, res: Response, user: UserDocument, pendingTwoFactor: boolean) {
  const old = readSessionCookie(req);
  if (old?.key === tenantKey()) await SessionModel.deleteOne({ tokenHash: hashToken(old.token) });
  const token = randomBytes(32).toString("base64url");
  await SessionModel.create({
    tokenHash: hashToken(token),
    user: user._id,
    pendingTwoFactor,
    expiresAt: new Date(Date.now() + SESSION_HOURS * 3_600_000),
    ip: req.ip,
    userAgent: req.get("user-agent")?.slice(0, 500),
  });
  setCookie(req, res, `${tenantKey()}.${token}`, SESSION_HOURS * 3600);
}

export async function endSession(req: Request, res: Response) {
  const cookie = readSessionCookie(req);
  const tenant = cookie && (await tenantForKey(cookie.key));
  if (cookie && tenant) await withTenant(tenant, () => SessionModel.deleteOne({ tokenHash: hashToken(cookie.token) }));
  setCookie(req, res, "", 0);
}

/** Signs a user out everywhere (after a password change, deactivation or reset). */
export async function endAllSessions(userId: Types.ObjectId, exceptSessionId?: Types.ObjectId) {
  await SessionModel.deleteMany({ user: userId, ...(exceptSessionId ? { _id: { $ne: exceptSessionId } } : {}) });
}

async function findSession(req: Request): Promise<{ session: SessionDocument; user: UserDocument; tenant: Tenant } | null> {
  const cookie = readSessionCookie(req);
  const tenant = cookie && (await tenantForKey(cookie.key));
  if (!cookie || !tenant) return null;
  return withTenant(tenant, async () => {
    const session = await SessionModel.findOne({ tokenHash: hashToken(cookie.token), expiresAt: { $gt: new Date() } });
    const user = session && (await UserModel.findById(session.user));
    if (!session || !user || user.status !== "active" || (user.sample && !sampleModeEnabled())) return null;
    if (Date.now() - session.lastSeenAt.getTime() > 60_000) {
      await SessionModel.updateOne({ _id: session._id }, { $set: { lastSeenAt: new Date() } });
    }
    return { session, user, tenant };
  });
}

// A Kanavoogle user's own account always loads from the platform, whatever school is open.
const PLATFORM_PATHS = /^\/(auth|platform|signup|verify|health)(\/|$)/;

/**
 * Reads the session cookie (if any) into req.auth and runs the rest of the request inside
 * the right database: the user's school, the platform, or the school a Kanavoogle user opened.
 * Never rejects a request for having no session.
 */
export const loadSession: RequestHandler = (req, _res, next) => {
  void withTenant(platformTenant(), async () => {
    try {
      const found = await findSession(req);
      let tenant: Tenant = platformTenant();
      if (found) {
        req.auth = found;
        tenant = found.tenant;
      }
      const requested = req.get("x-school");
      const fullySignedIn = found && !found.session.pendingTwoFactor && !setupRequired(found.user);
      const kanavoogle = found?.tenant.kind === "platform" && found.user.role === "kanavoogle";
      if (requested && fullySignedIn && kanavoogle && !PLATFORM_PATHS.test(req.path)) {
        const school = await tenantForSlug(requested.toLowerCase(), { activeOnly: false });
        if (!school) throw new ApiError(404, "school_not_found", "That school doesn't exist any more.");
        req.viewingSchool = school;
        tenant = school;
      }
      withTenant(tenant, () => next());
    } catch (error) {
      next(error);
    }
  });
};

/** Administrators of the school, and Kanavoogle staff who have opened it. */
export function isAdminLike(user: Pick<UserDocument, "role">): boolean {
  return user.role === "admin" || (user.role === "kanavoogle" && tenantContext()?.kind === "school");
}

/**
 * Rejects requests that aren't fully signed in. Pass allowSetup for the few
 * routes a user may use before finishing setup (new password, 2FA enrolment).
 */
export function requireAuth(options: { allowSetup?: boolean } = {}): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    const auth = req.auth;
    if (!auth) return next(new ApiError(401, "unauthenticated", "Please sign in"));
    if (auth.session.pendingTwoFactor) return next(new ApiError(401, "two_factor_required", "Enter your 2FA code"));
    if (!options.allowSetup && setupRequired(auth.user)) {
      return next(new ApiError(403, "setup_required", "Finish setting up your account first"));
    }
    next();
  };
}

/**
 * Kanavoogle staff pass wherever administrators do, but only inside a school they have
 * opened; on their own they only reach the platform routes that ask for "kanavoogle".
 */
export function requireRole(...roles: UserRole[]): RequestHandler {
  return (req, _res, next) => {
    let role = req.auth?.user.role as UserRole | undefined;
    if (!role) return next(new ApiError(401, "unauthenticated", "Please sign in"));
    // Only an account from the platform database is really Kanavoogle staff.
    if (role === "kanavoogle" && req.auth?.tenant.kind !== "platform") role = undefined;
    if (!role) return next(new ApiError(403, "forbidden", "You don't have access to this"));
    const inSchool = tenantContext()?.kind === "school";
    const allowed = role === "kanavoogle" ? (roles.includes("kanavoogle") && !inSchool) || (roles.includes("admin") && inSchool) : roles.includes(role);
    if (!allowed) {
      const message = role === "kanavoogle" && roles.includes("admin") ? "Open a school first (Schools page)" : "You don't have access to this";
      return next(new ApiError(403, "forbidden", message));
    }
    next();
  };
}

/** The signed-in user (call only after requireAuth). */
export function currentUser(req: Request): UserDocument {
  if (!req.auth) throw new ApiError(401, "unauthenticated", "Please sign in");
  return req.auth.user;
}
