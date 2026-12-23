import { authedRoute, idParam } from "@/server/http/api.ts";
import { exportThread } from "@/server/services/chat/threads.ts";

/** The conversation as a Markdown download. */
export const GET = authedRoute(async ({ actor, params }) => {
  const file = await exportThread(actor, idParam(params, "threadId"));
  const name =
    file.title
      .replace(/[^\p{L}\p{N} _-]/gu, "")
      .trim()
      .slice(0, 60) || "conversation";
  return new Response(file.markdown, {
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}.md`,
    },
  });
});
