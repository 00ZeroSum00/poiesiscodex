"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/features/api/client.ts";
import type { MatrixDto } from "@/shared/schemas/codex.ts";

/**
 * Codex presence per scene (ADR-074), refreshed shortly after the outline or the Codex
 * changes so the Matrix and the scene cards agree with Grid and Outline (PLN-019).
 */
export function useMatrix(
  novelId: string,
  structure: unknown,
  codexRevision: number,
): MatrixDto | null {
  const [matrix, setMatrix] = useState<MatrixDto | null>(null);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      apiFetch<MatrixDto>(`/novels/${novelId}/matrix`)
        .then((next) => {
          if (live) setMatrix(next);
        })
        .catch(() => undefined);
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [novelId, structure, codexRevision]);
  return matrix;
}
