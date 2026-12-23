import type pg from "pg";

/** Lists ordinary tables in the public schema, in a stable order. */
export async function listTables(client: pg.Client): Promise<string[]> {
  const result = await client.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
     ORDER BY table_name`,
  );
  return result.rows.map((row) => row.table_name);
}

/** Exact row counts for every public table (identifiers come from the catalogue, quoted). */
export async function countRows(client: pg.Client): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of await listTables(client)) {
    const quoted = `"${table.replaceAll('"', '""')}"`;
    const result = await client.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM public.${quoted}`,
    );
    counts[table] = Number(result.rows[0]?.n ?? "0");
  }
  return counts;
}

export async function appliedMigrations(client: pg.Client): Promise<string[]> {
  const result = await client.query<{ migration_name: string }>(
    `SELECT migration_name FROM _prisma_migrations
     WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
     ORDER BY migration_name`,
  );
  return result.rows.map((row) => row.migration_name);
}
