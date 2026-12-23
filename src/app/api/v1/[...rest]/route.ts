import { authedRoute } from "@/server/http/api.ts";
import { notFound } from "@/server/http/errors.ts";

// Unknown API paths: 401 without a session, otherwise the standard 404 envelope.
const handler = authedRoute(() => Promise.reject(notFound()));

export { handler as GET, handler as POST, handler as PUT, handler as PATCH, handler as DELETE };
