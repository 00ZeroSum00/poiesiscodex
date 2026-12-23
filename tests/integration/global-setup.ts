import { recreateAndMigrate, testDatabaseUrl } from "../support/test-database.ts";

export default async function setup(): Promise<void> {
  await recreateAndMigrate(testDatabaseUrl("poiesis_test"));
}
