import "server-only";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client.ts";
import { serverEnv } from "@/server/env.ts";
import { lazy } from "@/server/lazy.ts";

// One Prisma client per process, created on first use (so `next build` can import route
// modules without a database configuration). In development the instance is kept on
// globalThis because Next.js reloads modules on change.
const globalForPrisma = globalThis as unknown as { poiesisPrisma?: PrismaClient };

function createClient(): PrismaClient {
  if (globalForPrisma.poiesisPrisma) return globalForPrisma.poiesisPrisma;
  const adapter = new PrismaPg({ connectionString: serverEnv().DATABASE_URL, max: 10 });
  const client = new PrismaClient({ adapter });
  if (process.env.NODE_ENV !== "production") globalForPrisma.poiesisPrisma = client;
  return client;
}

export const db: PrismaClient = lazy(createClient);

export type Db = PrismaClient;
/** The client handed to `db.$transaction(async (tx) => …)` callbacks. */
export type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];
