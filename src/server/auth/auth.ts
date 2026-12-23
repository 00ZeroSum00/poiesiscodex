import "server-only";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { recordAudit } from "@/server/audit/audit.ts";
import {
  checkLoginThrottle,
  clearLoginFailures,
  recordLoginFailure,
} from "@/server/auth/throttle.ts";
import { db } from "@/server/db/client.ts";
import { appOrigin, serverEnv } from "@/server/env.ts";
import { newId } from "@/server/ids.ts";
import { lazy } from "@/server/lazy.ts";
import { logger } from "@/server/logging/logger.ts";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/shared/auth/password-policy.ts";

const SIGN_IN_PATH = "/sign-in/email";

function emailFromBody(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const email = (body as { email?: unknown }).email;
  return typeof email === "string" && email.length > 0 && email.length <= 254 ? email : null;
}

function createAuth() {
  const env = serverEnv();
  const secure = new URL(env.APP_URL).protocol === "https:";

  return betterAuth({
    appName: "PoiesisCodex",
    baseURL: env.APP_URL,
    secret: env.SESSION_SECRET,
    trustedOrigins: [appOrigin()],
    database: prismaAdapter(db, { provider: "postgresql" }),
    telemetry: { enabled: false },
    // Changing the password goes through /api/v1/account/password, which adds the per-account
    // lockout and the audit record (ADR-142).
    disabledPaths: ["/change-password", "/verify-password"],
    emailAndPassword: {
      enabled: true,
      // Accounts are only created by the one-time owner bootstrap (FND-005).
      disableSignUp: true,
      minPasswordLength: PASSWORD_MIN_LENGTH,
      maxPasswordLength: PASSWORD_MAX_LENGTH,
      autoSignIn: false,
    },
    user: {
      additionalFields: {
        role: { type: "string", required: false, input: false, defaultValue: "member" },
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7, // 7 days
      updateAge: 60 * 60 * 24, // refreshed at most daily while in use
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 120,
      customRules: {
        [SIGN_IN_PATH]: { window: 60, max: 10 },
      },
    },
    advanced: {
      cookiePrefix: "poiesis",
      useSecureCookies: secure,
      database: { generateId: () => newId() },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== SIGN_IN_PATH) return;
        const email = emailFromBody(ctx.body);
        if (!email) return;
        const status = await checkLoginThrottle(db, email);
        if (status.locked) {
          await recordAudit(db, {
            actorId: null,
            action: "auth.sign_in_locked",
            metadata: { retryAfterSeconds: status.retryAfterSeconds },
          });
          throw new APIError(
            "TOO_MANY_REQUESTS",
            {
              code: "ACCOUNT_TEMPORARILY_LOCKED",
              message: `Too many failed sign-in attempts. Try again in ${status.retryAfterSeconds} seconds.`,
              retryAfterSeconds: status.retryAfterSeconds,
            },
            { "Retry-After": String(status.retryAfterSeconds) },
          );
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path === SIGN_IN_PATH) {
          const email = emailFromBody(ctx.body);
          if (!email) return;
          const returned: unknown = ctx.context.returned;
          if (returned instanceof APIError) {
            if (returned.statusCode === 401) {
              const { failures, lockedUntil } = await recordLoginFailure(db, email);
              await recordAudit(db, {
                actorId: null,
                action: "auth.sign_in_failed",
                metadata: { failures, locked: lockedUntil !== null },
              });
            }
            return;
          }
          const session = ctx.context.newSession;
          if (session) {
            await clearLoginFailures(db, email);
            await recordAudit(db, {
              actorId: session.user.id,
              action: "auth.sign_in",
              objectType: "session",
              objectId: session.session.id,
            });
          }
        }
      }),
    },
    databaseHooks: {
      session: {
        delete: {
          after: async (session) => {
            await recordAudit(db, {
              actorId: session.userId,
              action: "auth.sign_out",
              objectType: "session",
              objectId: session.id,
            }).catch((error: unknown) => {
              logger.warn({ err: error }, "audit write failed for sign-out");
            });
          },
        },
      },
    },
    plugins: [nextCookies()],
  });
}

type Auth = ReturnType<typeof createAuth>;
const globalForAuth = globalThis as unknown as { poiesisAuth?: Auth };

/** Created on first use, so `next build` can import routes without runtime configuration. */
export const auth: Auth = lazy(() => {
  if (globalForAuth.poiesisAuth) return globalForAuth.poiesisAuth;
  const instance = createAuth();
  if (process.env.NODE_ENV !== "production") globalForAuth.poiesisAuth = instance;
  return instance;
});
