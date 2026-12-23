import { z } from "zod";
import { authedRoute, readJson, readQuery } from "@/server/http/api.ts";
import { db } from "@/server/db/client.ts";
import { createPrompt, listPrompts } from "@/server/services/prompts/library.ts";
import { promptCreateSchema } from "@/shared/schemas/prompts.ts";

export const GET = authedRoute(async ({ req, actor }) => {
  const { archived } = readQuery(req, z.object({ archived: z.enum(["0", "1"]).default("0") }));
  return listPrompts(db, actor, { includeArchived: archived === "1" });
});

export const POST = authedRoute(
  async ({ req, actor }) =>
    Response.json(await createPrompt(db, actor, await readJson(req, promptCreateSchema)), {
      status: 201,
    }),
  { idempotent: true },
);
