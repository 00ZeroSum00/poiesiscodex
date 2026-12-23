"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { apiFetch } from "@/features/api/client.ts";
import type { MapFeatureDto } from "@/shared/schemas/atlas.ts";

// "On maps" with a Codex entry or a scene (P14-05, ADR-129): the markers and regions linked
// to it on maps this novel can see, each opening the Atlas at that place. Adding one is done
// on the map itself (its position has to be chosen there).

export function LinkedMapFeatures({
  novelId,
  target,
  label,
}: {
  novelId: string;
  target: { entryId: string } | { sceneId: string };
  /** What the features are shown with: an entry's name or a scene's title. */
  label: string;
}) {
  const [items, setItems] = useState<MapFeatureDto[] | null>(null);
  const query = "entryId" in target ? `entryId=${target.entryId}` : `sceneId=${target.sceneId}`;

  useEffect(() => {
    let live = true;
    apiFetch<MapFeatureDto[]>(`/novels/${novelId}/map-features?${query}`)
      .then((list) => {
        if (live) setItems(list);
      })
      .catch(() => {
        if (live) setItems([]);
      });
    return () => {
      live = false;
    };
  }, [novelId, query]);

  return (
    <section aria-label={`On maps: ${label}`} className="flex flex-col gap-2">
      <h3 className="font-medium">On maps</h3>
      {items === null ? (
        <p className="text-xs text-ink-muted">Loading…</p>
      ) : items.length === 0 ? (
        <p className="text-xs text-ink-muted">
          Not on any map yet. In World → Atlas, add a marker or region and link it here.
        </p>
      ) : (
        <ul className="flex flex-col gap-1">
          {items.map((feature) => (
            <li key={feature.id}>
              <Link
                className="hover:underline"
                href={`/novels/${novelId}/world/atlas?map=${feature.mapId}&feature=${feature.id}`}
              >
                {feature.label}
              </Link>{" "}
              <span className="text-xs text-ink-muted">
                {feature.kind === "marker" ? "Marker" : "Region"} on {feature.mapTitle}
              </span>
            </li>
          ))}
        </ul>
      )}
      <Link className="self-start text-xs underline" href={`/novels/${novelId}/world/atlas`}>
        Open the Atlas
      </Link>
    </section>
  );
}
