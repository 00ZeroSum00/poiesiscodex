// Liveness: the process is up and serving. No dependencies, no details.
export function GET(): Response {
  return Response.json({ status: "ok" }, { headers: { "cache-control": "no-store" } });
}
