import { hashPassword } from "better-auth/crypto";
import { POST as authPost } from "@/app/api/auth/[...all]/route.ts";
import { hashSetupToken, generateSetupToken } from "@/server/auth/setup-token-hash.ts";
import { db } from "@/server/db/client.ts";
import { newId } from "@/server/ids.ts";
import { bootstrapOwner } from "@/server/services/setup/bootstrap.ts";
import { assertDisposable } from "../support/test-database.ts";

export const ORIGIN = "http://localhost:3210";
export const OWNER = {
  name: "Ada Quillfeather",
  email: "owner@example.test",
  password: "correct horse battery staple",
};

const TABLES = [
  "BackupRun",
  "Mention",
  "MentionSource",
  "SnippetRevision",
  "ChatMessage",
  "ChatThread",
  "GenerationRun",
  "PromptDefault",
  "PromptVersion",
  "Prompt",
  "ModelCollectionItem",
  "ModelCollection",
  "ModelDefinition",
  "ModelConnection",
  "Snippet",
  "CodexEntryRevision",
  "CodexProgression",
  "SceneReference",
  "CodexRelation",
  "CodexFieldValue",
  "StoryEventLink",
  "StoryEvent",
  "StoryCalendar",
  "MapFeatureLink",
  "MapFeature",
  "MapLayer",
  "CodexFieldDefinition",
  "CodexEntryTag",
  "CodexTag",
  "CodexAlias",
  "CodexEntry",
  "SceneRevision",
  "SceneContent",
  "SceneLabelLink",
  "Scene",
  "SceneLabel",
  "Chapter",
  "Act",
  "OutlineTemplate",
  "Novel",
  "Series",
  "Asset",
  "IdempotencyRecord",
  "AuditEvent",
  "Job",
  "Membership",
  "Workspace",
  "UserPreference",
  "Session",
  "Account",
  "Verification",
  "RateLimit",
  "LoginThrottle",
  "OwnerSetupToken",
  "User",
];

/** Empties every table in the disposable test database. */
export async function resetDb(): Promise<void> {
  assertDisposable(process.env.DATABASE_URL ?? "");
  await db.$executeRawUnsafe(`TRUNCATE ${TABLES.map((t) => `"${t}"`).join(", ")} CASCADE`);
}

export async function issueToken(minutes = 30): Promise<string> {
  const token = generateSetupToken();
  await db.ownerSetupToken.create({
    data: {
      id: newId(),
      tokenHash: hashSetupToken(token),
      expiresAt: new Date(Date.now() + minutes * 60_000),
    },
  });
  return token;
}

export async function createOwner(): Promise<{ userId: string; workspaceId: string }> {
  const token = await issueToken();
  return bootstrapOwner(db, { token, ...OWNER });
}

interface CallOptions {
  method?: string;
  body?: unknown;
  rawBody?: string;
  cookie?: string;
  origin?: string | null;
  headers?: Record<string, string>;
}

export function makeRequest(path: string, options: CallOptions = {}): Request {
  const headers = new Headers(options.headers);
  const method = options.method ?? (options.body === undefined ? "GET" : "POST");
  if (options.cookie) headers.set("cookie", options.cookie);
  if (options.origin !== null && method !== "GET") headers.set("origin", options.origin ?? ORIGIN);
  let body: string | undefined;
  if (options.rawBody !== undefined) body = options.rawBody;
  else if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
  }
  if (body !== undefined) headers.set("content-length", String(Buffer.byteLength(body)));
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body }),
  });
}

type Handler = (
  req: Request,
  ctx: { params: Promise<Record<string, string | string[]>> },
) => Promise<Response>;

export function call(
  handler: Handler,
  req: Request,
  params: Record<string, string | string[]> = {},
) {
  return handler(req, { params: Promise.resolve(params) });
}

/** Collapses Set-Cookie headers into a Cookie request header value. */
export function cookieFrom(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .filter((pair): pair is string => Boolean(pair) && !pair?.endsWith("="))
    .join("; ");
}

export async function signIn(email: string, password: string): Promise<string> {
  const response = await authPost(
    makeRequest("/api/auth/sign-in/email", { body: { email, password } }),
  );
  if (response.status !== 200) throw new Error(`sign-in failed: ${String(response.status)}`);
  return cookieFrom(response);
}

export const OTHER = {
  name: "Bram Inkwell",
  email: "other@example.test",
  password: "another long synthetic password",
};

/**
 * A second user owning a separate workspace (synthetic; real members arrive in Phase 12).
 * Used to prove that nothing in one workspace is visible or linkable from another.
 */
export async function createOtherWorkspace(): Promise<{ userId: string; workspaceId: string }> {
  const userId = newId();
  const workspaceId = newId();
  await db.user.create({
    data: { id: userId, name: OTHER.name, email: OTHER.email, role: "member" },
  });
  await db.account.create({
    data: {
      id: newId(),
      accountId: userId,
      providerId: "credential",
      userId,
      password: await hashPassword(OTHER.password),
    },
  });
  await db.workspace.create({
    data: { id: workspaceId, name: "Other workspace", ownerId: userId },
  });
  await db.membership.create({ data: { id: newId(), workspaceId, userId, role: "owner" } });
  return { userId, workspaceId };
}
