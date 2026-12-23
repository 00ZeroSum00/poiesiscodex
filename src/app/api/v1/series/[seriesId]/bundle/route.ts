import { bundleDownload } from "@/server/http/bundle-routes.ts";

export const GET = bundleDownload("series", "seriesId");
