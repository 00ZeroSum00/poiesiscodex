import { coverRoutes } from "@/server/http/cover-routes.ts";

export const { PUT, PATCH, DELETE } = coverRoutes("series", "seriesId");
