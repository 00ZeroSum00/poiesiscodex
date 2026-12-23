import "server-only";
import { ApiError } from "@/server/http/errors.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BUILTIN = /^builtin:[a-z0-9-]{1,40}$/;

/** A prompt id from the path: a UUID or a built-in id such as `builtin:beat-prose`. */
export function promptParam(params: Record<string, string>): string {
  let value = params.promptId ?? "";
  try {
    value = decodeURIComponent(value);
  } catch {
    throw new ApiError("not_found", "Not found.");
  }
  if (UUID.test(value)) return value.toLowerCase();
  if (BUILTIN.test(value)) return value;
  throw new ApiError("not_found", "Not found.");
}
