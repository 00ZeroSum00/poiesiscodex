"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useToast } from "@/components/ui/toast.tsx";
import {
  ApiClientError,
  apiFetch,
  conflictReason,
  errorMessage,
  newIdempotencyKey,
} from "@/features/api/client.ts";
import {
  applyMove,
  describePosition,
  locate,
  patchNode,
  type AnyNode,
  type MoveTarget,
} from "@/features/plan/structure-ops.ts";
import { OUTLINE_EVENT } from "@/features/tabs/events.ts";
import { useReportSaveState } from "@/features/project/project-shell.tsx";
import type {
  ActDto,
  ArchivedItemDto,
  ChapterDto,
  LabelColor,
  LabelDto,
  MoveResultDto,
  NodeKind,
  SceneDetailField,
  SceneDetailRestoreDto,
  SceneDto,
  StructureDto,
  TemplateDto,
} from "@/shared/schemas/structure.ts";

// The Plan workspace's single client store (PLN-019): Grid and Outline render the same
// document. Every write sends the version on screen. Moves update the screen first and
// are confirmed by the server; on any conflict the latest structure is loaded instead of
// overwriting someone else's change (PLN-020).

export type Outcome =
  { ok: true } | { ok: false; conflict: boolean; reason: string | null; message: string };

const PATH: Record<NodeKind, string> = { act: "acts", chapter: "chapters", scene: "scenes" };
const NOUN: Record<NodeKind, string> = { act: "act", chapter: "chapter", scene: "scene" };

export function useStructure(novelId: string) {
  const toast = useToast();
  const reportSave = useReportSaveState();
  const [structure, setStructure] = useState<StructureDto | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const latest = useRef<StructureDto | null>(null);
  useEffect(() => {
    latest.current = structure;
  }, [structure]);
  const generation = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++generation.current;
    try {
      const next = await apiFetch<StructureDto>(`/novels/${novelId}/structure`);
      if (mine === generation.current) {
        setStructure(next);
        setLoadError(null);
      }
    } catch (error) {
      if (mine === generation.current)
        setLoadError(errorMessage(error, "Couldn't load the outline."));
    }
  }, [novelId]);

  // First load (and on switching novels); later refreshes go through reload().
  useEffect(() => {
    const mine = ++generation.current;
    apiFetch<StructureDto>(`/novels/${novelId}/structure`)
      .then((next) => {
        if (mine === generation.current) setStructure(next);
      })
      .catch((error: unknown) => {
        if (mine === generation.current) {
          setLoadError(errorMessage(error, "Couldn't load the outline."));
        }
      });
  }, [novelId]);

  const announce = useCallback((text: string) => {
    // Re-announce identical text by clearing first.
    setAnnouncement("");
    setTimeout(() => {
      setAnnouncement(text);
    }, 30);
  }, []);

  /** Runs a write, reporting save state; on conflict reloads and explains. */
  const write = useCallback(
    async <T>(run: () => Promise<T>, failTitle: string): Promise<{ value: T } | Outcome> => {
      reportSave("saving");
      try {
        const value = await run();
        reportSave("saved");
        window.dispatchEvent(new Event(OUTLINE_EVENT));
        return { value };
      } catch (error) {
        const reason = conflictReason(error);
        const isConflict =
          error instanceof ApiClientError &&
          (error.code === "version_conflict" ||
            reason === "stale_position" ||
            reason === "parent_unavailable");
        if (isConflict) {
          reportSave("conflict");
          toast.show({
            title: "Changed somewhere else",
            description: "The latest outline is now shown. Your change was not applied.",
            tone: "danger",
          });
          await reload();
          reportSave("idle");
        } else {
          reportSave("error");
          if (reason !== "parent_archived") {
            toast.show({ title: failTitle, description: errorMessage(error), tone: "danger" });
          }
        }
        return { ok: false, conflict: isConflict, reason, message: errorMessage(error) };
      }
    },
    [reload, reportSave, toast],
  );

  const done = (result: { value: unknown } | Outcome): Outcome =>
    "value" in result ? { ok: true } : result;

  // ----- Create ----------------------------------------------------------------------

  const createAct = useCallback(
    async (afterId?: string | null): Promise<string | null> => {
      const result = await write(
        () =>
          apiFetch<ActDto>(`/novels/${novelId}/acts`, {
            method: "POST",
            body: afterId === undefined ? {} : { afterId },
            headers: { "idempotency-key": newIdempotencyKey() },
          }),
        "Couldn't add the act",
      );
      if (!("value" in result)) return null;
      await reload();
      announce("Act added.");
      return result.value.id;
    },
    [announce, novelId, reload, write],
  );

  const createChapter = useCallback(
    async (actId: string, afterId?: string | null): Promise<string | null> => {
      const result = await write(
        () =>
          apiFetch<ChapterDto>(`/acts/${actId}/chapters`, {
            method: "POST",
            body: afterId === undefined ? {} : { afterId },
            headers: { "idempotency-key": newIdempotencyKey() },
          }),
        "Couldn't add the chapter",
      );
      if (!("value" in result)) return null;
      await reload();
      announce("Chapter added.");
      return result.value.id;
    },
    [announce, reload, write],
  );

  const createScene = useCallback(
    async (chapterId: string, afterId?: string | null, title?: string): Promise<string | null> => {
      const result = await write(
        () =>
          apiFetch<SceneDto>(`/chapters/${chapterId}/scenes`, {
            method: "POST",
            body: {
              ...(afterId === undefined ? {} : { afterId }),
              ...(title ? { title } : {}),
            },
            headers: { "idempotency-key": newIdempotencyKey() },
          }),
        "Couldn't add the scene",
      );
      if (!("value" in result)) return null;
      await reload();
      announce("Scene added.");
      return result.value.id;
    },
    [announce, reload, write],
  );

  // ----- Update ----------------------------------------------------------------------

  const updateNode = useCallback(
    async (kind: NodeKind, node: AnyNode, patch: Record<string, unknown>): Promise<Outcome> => {
      const result = await write(
        () =>
          apiFetch<AnyNode>(`/${PATH[kind]}/${node.id}`, {
            method: "PATCH",
            body: { expectedVersion: node.version, ...patch },
          }),
        `Couldn't save the ${NOUN[kind]}`,
      );
      if ("value" in result) {
        const saved = result.value;
        setStructure((current) => {
          if (!current) return current;
          // Keep the nested lists on screen; take the node's own fields from the server.
          const fields: Record<string, unknown> = { ...saved };
          delete fields.chapters;
          delete fields.scenes;
          return patchNode(current, kind, node.id, fields);
        });
      }
      return done(result);
    },
    [write],
  );

  /** Undo one recorded change to a scene's details (ADR-114). */
  const restoreSceneDetails = useCallback(
    async (
      scene: SceneDto,
      changeId: string,
    ): Promise<Outcome & { skipped?: SceneDetailField[] }> => {
      const result = await write(
        () =>
          apiFetch<SceneDetailRestoreDto>(`/scene-detail-changes/${changeId}/restore`, {
            method: "POST",
            body: { expectedVersion: scene.version },
          }),
        "Couldn't undo the change",
      );
      if (!("value" in result)) return result;
      const saved = result.value.scene;
      setStructure((current) =>
        current ? patchNode(current, "scene", scene.id, { ...saved }) : current,
      );
      return { ok: true, skipped: result.value.skipped };
    },
    [write],
  );

  // ----- Move ------------------------------------------------------------------------

  const move = useCallback(
    async (kind: NodeKind, id: string, target: MoveTarget): Promise<Outcome> => {
      const before = latest.current;
      if (!before) return { ok: false, conflict: false, reason: null, message: "Not loaded." };
      const at = locate(before, kind, id);
      if (!at) return { ok: false, conflict: false, reason: null, message: "Not found." };
      const optimistic = applyMove(before, kind, id, target);
      setStructure(optimistic);
      const result = await write(
        () =>
          apiFetch<MoveResultDto>(`/${PATH[kind]}/${id}/move`, {
            method: "POST",
            body: {
              expectedVersion: at.node.version,
              ...(kind === "act" ? {} : { parentId: target.parentId }),
              afterId: target.afterId,
            },
          }),
        `Couldn't move the ${NOUN[kind]}`,
      );
      if ("value" in result) {
        setStructure((current) =>
          current ? patchNode(current, kind, id, { version: result.value.version }) : current,
        );
        announce(`Moved to ${describePosition(optimistic, kind, id)}.`);
        return { ok: true };
      }
      if (!result.ok && !result.conflict) setStructure(before);
      return result;
    },
    [announce, write],
  );

  // ----- Whole-structure operations ----------------------------------------------------

  const replaceWith = useCallback(
    async (run: () => Promise<StructureDto>, failTitle: string, said: string): Promise<Outcome> => {
      const result = await write(run, failTitle);
      if ("value" in result) {
        setStructure(result.value);
        announce(said);
      }
      return done(result);
    },
    [announce, write],
  );

  const archive = useCallback(
    (kind: NodeKind, node: AnyNode) =>
      replaceWith(
        () =>
          apiFetch<StructureDto>(`/${PATH[kind]}/${node.id}/lifecycle`, {
            method: "POST",
            body: { expectedVersion: node.version, action: "archive" },
          }),
        `Couldn't archive the ${NOUN[kind]}`,
        `${NOUN[kind][0]?.toUpperCase() ?? ""}${NOUN[kind].slice(1)} archived. Restore it from the archive.`,
      ),
    [replaceWith],
  );

  const restore = useCallback(
    (item: ArchivedItemDto, destinationId?: string) =>
      replaceWith(
        () =>
          apiFetch<StructureDto>(`/${PATH[item.kind]}/${item.id}/lifecycle`, {
            method: "POST",
            body: {
              expectedVersion: item.version,
              action: "unarchive",
              ...(destinationId ? { destinationId } : {}),
            },
          }),
        `Couldn't restore the ${NOUN[item.kind]}`,
        "Restored.",
      ),
    [replaceWith],
  );

  const duplicate = useCallback(
    (kind: NodeKind, node: AnyNode) =>
      replaceWith(
        () =>
          apiFetch<StructureDto>(`/${PATH[kind]}/${node.id}/duplicate`, {
            method: "POST",
            body: { expectedVersion: node.version },
            headers: { "idempotency-key": newIdempotencyKey() },
          }),
        `Couldn't duplicate the ${NOUN[kind]}`,
        "Copy added after the original.",
      ),
    [replaceWith],
  );

  const split = useCallback(
    (kind: "act" | "chapter", node: AnyNode, atId: string) =>
      replaceWith(
        () =>
          apiFetch<StructureDto>(`/${PATH[kind]}/${node.id}/split`, {
            method: "POST",
            body: { expectedVersion: node.version, atId },
          }),
        `Couldn't split the ${NOUN[kind]}`,
        `${kind === "act" ? "Act" : "Chapter"} split in two.`,
      ),
    [replaceWith],
  );

  const applyTemplate = useCallback(
    (template: TemplateDto) =>
      replaceWith(
        () =>
          apiFetch<StructureDto>(`/novels/${novelId}/structure/template`, {
            method: "POST",
            body: { templateId: template.id },
            headers: { "idempotency-key": newIdempotencyKey() },
          }),
        "Couldn't apply the template",
        `${template.name} added.`,
      ),
    [novelId, replaceWith],
  );

  const createFromOutline = useCallback(
    (text: string, scenes: number) =>
      replaceWith(
        () =>
          apiFetch<StructureDto>(`/novels/${novelId}/structure/outline`, {
            method: "POST",
            body: { text },
            headers: { "idempotency-key": newIdempotencyKey() },
          }),
        "Couldn't create the outline",
        `Outline added: ${String(scenes)} ${scenes === 1 ? "scene" : "scenes"}.`,
      ),
    [novelId, replaceWith],
  );

  // ----- Labels ----------------------------------------------------------------------

  const createLabel = useCallback(
    async (name: string, color: LabelColor): Promise<Outcome> => {
      const result = await write(
        () =>
          apiFetch<LabelDto>(`/novels/${novelId}/labels`, {
            method: "POST",
            body: { name, color },
            headers: { "idempotency-key": newIdempotencyKey() },
          }),
        "Couldn't add the label",
      );
      if ("value" in result) {
        const label = result.value;
        setStructure((current) =>
          current ? { ...current, labels: [...current.labels, label] } : current,
        );
      }
      return done(result);
    },
    [novelId, write],
  );

  const updateLabel = useCallback(
    async (label: LabelDto, patch: { name?: string; color?: LabelColor }): Promise<Outcome> => {
      const result = await write(
        () =>
          apiFetch<LabelDto>(`/labels/${label.id}`, {
            method: "PATCH",
            body: { expectedVersion: label.version, ...patch },
          }),
        "Couldn't save the label",
      );
      if ("value" in result) {
        const saved = result.value;
        setStructure((current) =>
          current
            ? { ...current, labels: current.labels.map((l) => (l.id === saved.id ? saved : l)) }
            : current,
        );
      }
      return done(result);
    },
    [write],
  );

  const deleteLabel = useCallback(
    async (label: LabelDto): Promise<Outcome> => {
      const result = await write(
        () =>
          apiFetch<undefined>(`/labels/${label.id}`, {
            method: "DELETE",
            body: { expectedVersion: label.version },
          }),
        "Couldn't delete the label",
      );
      if ("value" in result) await reload();
      return done(result);
    },
    [reload, write],
  );

  return {
    structure,
    loadError,
    announcement,
    reload,
    announce,
    createAct,
    createChapter,
    createScene,
    updateNode,
    restoreSceneDetails,
    move,
    archive,
    restore,
    duplicate,
    split,
    applyTemplate,
    createFromOutline,
    createLabel,
    updateLabel,
    deleteLabel,
  };
}

export type StructureStore = ReturnType<typeof useStructure>;
