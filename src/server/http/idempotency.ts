import "server-only";
import { createHash } from "node:crypto";
import { Prisma } from "@/generated/prisma/client.ts";
import { db } from "@/server/db/client.ts";
import { ApiError } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";

// Idempotency-Key support for creates (MP§7). The first request with a key reserves it;
// a repeat with the same key and body gets the stored response instead of creating a
// second object; a repeat with a different body is refused. Keys are per user.

const KEY_FORMAT = /^[A-Za-z0-9_-]{8,128}$/;

export async function withIdempotency(
  req: Request,
  userId: string,
  route: string,
  run: () => Promise<Response>,
): Promise<Response> {
  const key = req.headers.get("idempotency-key");
  if (key === null) return run();
  if (!KEY_FORMAT.test(key)) {
    throw new ApiError("invalid_request", "Idempotency-Key must be 8–128 letters, digits, - or _.");
  }
  const requestHash = createHash("sha256")
    .update(`${route}\n${await req.clone().text()}`)
    .digest("hex");

  const id = newId();
  try {
    await db.idempotencyRecord.create({
      data: { id, userId, key, route, requestHash, status: 0, body: {} },
    });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002")
      throw error;
    const existing = await db.idempotencyRecord.findUnique({
      where: { userId_key: { userId, key } },
    });
    if (!existing) throw error;
    if (existing.route !== route || existing.requestHash !== requestHash) {
      throw new ApiError(
        "conflict",
        "This Idempotency-Key was already used for a different request.",
        {
          details: { reason: "idempotency_key_reused" },
        },
      );
    }
    if (existing.status === 0) {
      throw new ApiError("conflict", "The same request is still being processed.", {
        details: { reason: "request_in_progress" },
      });
    }
    return Response.json(existing.body, {
      status: existing.status,
      headers: { "idempotency-replayed": "true" },
    });
  }

  let response: Response;
  try {
    response = await run();
  } catch (error) {
    await db.idempotencyRecord.delete({ where: { id } }).catch(() => undefined);
    throw error;
  }
  if (response.ok) {
    const body = (await response.clone().json()) as Prisma.InputJsonValue;
    await db.idempotencyRecord.update({ where: { id }, data: { status: response.status, body } });
  } else {
    await db.idempotencyRecord.delete({ where: { id } }).catch(() => undefined);
  }
  return response;
}
