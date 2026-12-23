import { db } from "@/server/db/client.ts";
import { authedRoute, readJson, readQuery } from "@/server/http/api.ts";
import { createNovel, listNovels } from "@/server/services/library/novels.ts";
import { libraryQuerySchema, novelCreateSchema } from "@/shared/schemas/library.ts";

export const GET = authedRoute(({ req, actor }) =>
  listNovels(db, actor, readQuery(req, libraryQuerySchema)),
);

export const POST = authedRoute(
  async ({ req, actor, requestId }) => {
    const input = await readJson(req, novelCreateSchema);
    return Response.json(await createNovel(db, actor, input, { requestId }), { status: 201 });
  },
  { idempotent: true },
);
