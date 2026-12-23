/**
 * One part of a run split over several servers (`pnpm test:e2e:parts` sets E2E_PART to 1…4);
 * 0 for the whole suite on one server. Each part has its own port, database and stored files.
 */
export const E2E_PART = /^[1-4]$/.test(process.env.E2E_PART ?? "")
  ? Number(process.env.E2E_PART)
  : 0;
const suffix = E2E_PART === 0 ? "" : `-${String(E2E_PART)}`;
export const E2E_PORT = E2E_PART === 0 ? 3211 : 3220 + E2E_PART;
export const E2E_DATABASE = E2E_PART === 0 ? "poiesis_e2e" : `poiesis_part${String(E2E_PART)}_e2e`;
export const E2E_ASSETS = `data/e2e-assets${suffix}`;
export const E2E_RESULTS = `test-results${suffix}`;
export const E2E_REPORT = `playwright-report${suffix}`;
export const E2E_ORIGIN = `http://localhost:${E2E_PORT}`;
export const E2E_OWNER = {
  name: "Mira Testwright",
  email: "e2e-owner@example.test",
  password: "an e2e password that is long enough",
};
