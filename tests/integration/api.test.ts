import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { POST as authPost } from "@/app/api/auth/[...all]/route.ts";
import * as unknownRoute from "@/app/api/v1/[...rest]/route.ts";
import { GET as meGet } from "@/app/api/v1/me/route.ts";
import { GET as prefsGet, PATCH as prefsPatch } from "@/app/api/v1/me/preferences/route.ts";
import { db } from "@/server/db/client.ts";
import { isOutdatedDatabase, outdatedDatabase } from "@/server/http/errors.ts";
import { OWNER, call, cookieFrom, createOwner, makeRequest, resetDb } from "./helpers.ts";

let cookie = "";

beforeEach(async () => {
  await resetDb();
  await createOwner();
  const response = await authPost(
    makeRequest("/api/auth/sign-in/email", {
      body: { email: OWNER.email, password: OWNER.password },
    }),
  );
  cookie = cookieFrom(response);
});

afterAll(async () => {
  await db.$disconnect();
});

interface Envelope {
  error: {
    code: string;
    message: string;
    requestId: string;
    details?: { currentVersion?: number };
  };
}

describe("unauthenticated access is rejected (gate)", () => {
  it.each([
    ["GET /me", () => call(meGet, makeRequest("/api/v1/me"))],
    ["GET /me/preferences", () => call(prefsGet, makeRequest("/api/v1/me/preferences"))],
    [
      "PATCH /me/preferences",
      () =>
        call(
          prefsPatch,
          makeRequest("/api/v1/me/preferences", {
            method: "PATCH",
            body: { expectedVersion: 1, theme: "dark" },
          }),
        ),
    ],
    [
      "GET unknown route",
      () => call(unknownRoute.GET, makeRequest("/api/v1/novels"), { rest: ["novels"] }),
    ],
  ])("%s → 401 envelope with request ID", async (_name, run) => {
    const response = await run();
    expect(response.status).toBe(401);
    const body = (await response.json()) as Envelope;
    expect(body.error.code).toBe("unauthenticated");
    expect(body.error.requestId).toBe(response.headers.get("x-request-id"));
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("an unknown route is a 404 envelope once signed in", async () => {
    const response = await call(unknownRoute.GET, makeRequest("/api/v1/novels", { cookie }), {
      rest: ["novels"],
    });
    expect(response.status).toBe(404);
    expect(((await response.json()) as Envelope).error.code).toBe("not_found");
  });
});

const DEFAULT_LAYOUT = {
  sidebarWidth: 300,
  sidebarCollapsed: false,
  sidebarTab: "codex",
  library: { tab: "novels", sort: "manual", group: "series", view: "grid" },
  plan: {
    view: "grid",
    summaries: true,
    cardSize: "normal",
    arrangement: "columns",
    mentions: true,
    matrixSource: "type",
    matrixValue: "character",
    matrixSwap: false,
  },
  write: {
    font: "literata",
    size: 18,
    width: "medium",
    spacing: "normal",
    scope: "chapter",
    panel: true,
    paragraphs: "small",
    align: "left",
    divider: "asterism",
    wordsPerPage: 250,
    wordsPerMinute: 230,
  },
  panel: { mode: "pinned", width: 380, split: 50 },
};

describe("preferences with optimistic concurrency (UI-002, FND-019)", () => {
  async function patch(
    body: unknown,
    extra: { origin?: string; contentType?: string; raw?: string } = {},
  ) {
    return call(
      prefsPatch,
      makeRequest("/api/v1/me/preferences", {
        method: "PATCH",
        cookie,
        ...(extra.raw === undefined ? { body } : { rawBody: extra.raw }),
        ...(extra.origin ? { origin: extra.origin } : {}),
        ...(extra.contentType ? { headers: { "content-type": extra.contentType } } : {}),
      }),
    );
  }

  it("reads defaults, then saves a theme and bumps the version", async () => {
    const initial = await call(prefsGet, makeRequest("/api/v1/me/preferences", { cookie }));
    expect(await initial.json()).toEqual({ theme: "dark", layout: DEFAULT_LAYOUT, version: 1 });

    const saved = await patch({ expectedVersion: 1, theme: "light" });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ theme: "light", layout: DEFAULT_LAYOUT, version: 2 });

    const reread = await call(prefsGet, makeRequest("/api/v1/me/preferences", { cookie }));
    expect(await reread.json()).toEqual({ theme: "light", layout: DEFAULT_LAYOUT, version: 2 });
  });

  it("merges layout patches and keeps the theme (UI-005)", async () => {
    const first = await patch({
      expectedVersion: 1,
      layout: { sidebarWidth: 360, library: { view: "list" } },
    });
    expect(await first.json()).toMatchObject({
      theme: "dark",
      layout: {
        sidebarWidth: 360,
        sidebarCollapsed: false,
        library: { view: "list", group: "series" },
      },
      version: 2,
    });
    const second = await patch({ expectedVersion: 2, layout: { library: { sort: "title" } } });
    expect(await second.json()).toMatchObject({
      layout: { sidebarWidth: 360, library: { view: "list", sort: "title" } },
      version: 3,
    });
  });

  it("rejects invalid layout values instead of storing them", async () => {
    for (const layout of [
      { sidebarWidth: 1000 },
      { sidebarWidth: 100 },
      { library: { view: "carousel" } },
      { somethingElse: true },
    ]) {
      const response = await patch({ expectedVersion: 1, layout });
      expect(response.status, JSON.stringify(layout)).toBe(400);
    }
    expect((await patch({ expectedVersion: 1 })).status).toBe(400);
  });

  it("a damaged stored layout falls back to defaults rather than breaking pages", async () => {
    await patch({ expectedVersion: 1, theme: "dark" });
    await db.userPreference.updateMany({ data: { layout: { sidebarWidth: "wide", library: 7 } } });
    const response = await call(prefsGet, makeRequest("/api/v1/me/preferences", { cookie }));
    expect(await response.json()).toEqual({ theme: "dark", layout: DEFAULT_LAYOUT, version: 2 });
  });

  it("a stale write gets 409 with the current version and changes nothing", async () => {
    await patch({ expectedVersion: 1, theme: "dark" });
    const stale = await patch({ expectedVersion: 1, theme: "light" });
    expect(stale.status).toBe(409);
    const body = (await stale.json()) as Envelope;
    expect(body.error.code).toBe("version_conflict");
    expect(body.error.details?.currentVersion).toBe(2);
    const row = await db.userPreference.findFirstOrThrow();
    expect(row.theme).toBe("dark");
  });

  it("two simultaneous writes with the same version: exactly one wins", async () => {
    const results = await Promise.all([
      patch({ expectedVersion: 1, theme: "dark" }),
      patch({ expectedVersion: 1, theme: "light" }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await db.userPreference.findFirstOrThrow()).version).toBe(2);
  });

  it("rejects an invalid theme with 400 and field details", async () => {
    const response = await patch({ expectedVersion: 1, theme: "neon" });
    expect(response.status).toBe(400);
    expect(((await response.json()) as Envelope).error.code).toBe("invalid_request");
  });

  it("rejects malformed JSON with 400", async () => {
    const response = await patch(undefined, { raw: "{not json", contentType: "application/json" });
    expect(response.status).toBe(400);
  });

  it("rejects non-JSON bodies with 415 (blocks HTML form CSRF)", async () => {
    const response = await patch(undefined, {
      raw: "theme=dark&expectedVersion=1",
      contentType: "application/x-www-form-urlencoded",
    });
    expect(response.status).toBe(415);
  });

  it("rejects a cross-origin write with 403 even with a valid session cookie (CSRF)", async () => {
    const response = await patch(
      { expectedVersion: 1, theme: "light" },
      { origin: "http://evil.example" },
    );
    expect(response.status).toBe(403);
    expect((await db.userPreference.findFirstOrThrow()).theme).toBe("dark");
  });

  it("rejects oversized bodies with 413", async () => {
    const response = await call(
      prefsPatch,
      makeRequest("/api/v1/me/preferences", {
        method: "PATCH",
        cookie,
        rawBody: JSON.stringify({
          expectedVersion: 1,
          theme: "dark",
          pad: "x".repeat(1024 * 1024),
        }),
        headers: { "content-type": "application/json" },
      }),
    );
    expect(response.status).toBe(413);
  });

  it("preferences survive sign-out and sign-in", async () => {
    await patch({ expectedVersion: 1, theme: "light" });
    await authPost(makeRequest("/api/auth/sign-out", { body: {}, cookie }));
    const again = cookieFrom(
      await authPost(
        makeRequest("/api/auth/sign-in/email", {
          body: { email: OWNER.email, password: OWNER.password },
        }),
      ),
    );
    const prefs = await call(prefsGet, makeRequest("/api/v1/me/preferences", { cookie: again }));
    expect(await prefs.json()).toMatchObject({ theme: "light", version: 2 });
  });
});

describe("route context handling", () => {
  // Regression: Next's production server passes no params object to static routes.
  it("handles routes invoked without a params context", async () => {
    const handler = prefsGet as unknown as (req: Request, ctx?: unknown) => Promise<Response>;
    expect((await handler(makeRequest("/api/v1/me/preferences", { cookie }))).status).toBe(200);
    expect((await handler(makeRequest("/api/v1/me/preferences", { cookie }), {})).status).toBe(200);
  });
});

describe("error responses never leak internals", () => {
  it("me returns only the public user fields", async () => {
    const response = await call(meGet, makeRequest("/api/v1/me", { cookie }));
    const body = (await response.json()) as { user: Record<string, unknown> };
    expect(Object.keys(body.user).sort()).toEqual(["email", "id", "name", "role"]);
  });
});

describe("an outdated database is reported plainly (ADR-077)", () => {
  // Real errors from PostgreSQL via Prisma: rename a table and a column inside a transaction
  // that is always rolled back, query through the same transaction, keep the error.
  async function capture(ddl: string, query: (tx: typeof db) => Promise<unknown>) {
    let captured: unknown = null;
    await db
      .$transaction(async (tx) => {
        await tx.$executeRawUnsafe(ddl);
        try {
          await query(tx as unknown as typeof db);
        } catch (error) {
          captured = error;
        }
        throw new Error("rollback");
      })
      .catch(() => undefined);
    return captured;
  }

  it("recognises a missing table and a missing column, not other errors", async () => {
    const table = await capture('ALTER TABLE "SceneLabel" RENAME TO "SceneLabel_old"', (tx) =>
      tx.sceneLabel.findMany(),
    );
    const column = await capture(
      'ALTER TABLE "SceneLabel" RENAME COLUMN "color" TO "colour_old"',
      (tx) => tx.sceneLabel.findMany(),
    );
    expect(isOutdatedDatabase(table)).toBe(true);
    expect(isOutdatedDatabase(column)).toBe(true);
    expect(isOutdatedDatabase(new Error("boom"))).toBe(false);
    expect(isOutdatedDatabase({ code: "P2002" })).toBe(false);
    expect(await db.sceneLabel.count()).toBe(0);
  });

  it("the envelope says how to fix it", () => {
    const error = outdatedDatabase();
    expect(error.status).toBe(503);
    expect(error.code).toBe("database_outdated");
    expect(error.message).toContain("pnpm db:migrate");
  });
});
