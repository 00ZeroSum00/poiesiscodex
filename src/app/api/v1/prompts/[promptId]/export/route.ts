import { authedRoute } from "@/server/http/api.ts";
import { promptParam } from "@/server/http/prompt-param.ts";
import { db } from "@/server/db/client.ts";
import { exportPrompt } from "@/server/services/prompts/library.ts";

/** One prompt and the components it uses, as a JSON file download. */
export const GET = authedRoute(async ({ actor, params }) => {
  const file = await exportPrompt(db, actor, promptParam(params));
  const name =
    file.prompt.name
      .replace(/[^\p{L}\p{N} _-]/gu, "")
      .trim()
      .slice(0, 60) || "prompt";
  return new Response(JSON.stringify(file, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}.prompt.json`,
    },
  });
});
