import { z } from "zod";
import { MAX_PLACE } from "@/shared/graph/graph.ts";

const coordinate = z.number().min(-MAX_PLACE).max(MAX_PLACE);

/** Places an entry in a novel's graph, moves it, or (`at: null`) lets it go (P18-03). */
export const graphPlaceSchema = z.strictObject({
  entryId: z.uuid(),
  at: z.strictObject({ x: coordinate, y: coordinate }).nullable(),
  /** The version last seen; 0 when the entry had no kept place. */
  expectedVersion: z.int().min(0),
});
export type GraphPlaceInput = z.infer<typeof graphPlaceSchema>;
