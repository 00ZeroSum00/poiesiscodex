import "server-only";
import type { Db, Tx } from "@/server/db/client.ts";
import { newId } from "@/server/ids.ts";

// Audit writer (FND-017). Records who did what to which object, never the content itself.
// Metadata is restricted to short primitive values with non-sensitive key names; anything
// else is a programming error and throws, so a careless caller fails tests instead of
// leaking secrets or manuscript text into the audit table.

export type AuditAction =
  | "owner.bootstrap"
  | "auth.sign_in"
  | "auth.sign_in_failed"
  | "auth.sign_in_locked"
  | "auth.sign_out"
  | "auth.sessions_revoked"
  | "auth.password_changed"
  | "auth.password_change_refused"
  | "auth.password_reset"
  | "auth.password_reset_refused"
  | "setup.token_rejected"
  | "novel.create"
  | "novel.update"
  | "novel.move"
  | "novel.archive"
  | "novel.unarchive"
  | "novel.trash"
  | "novel.untrash"
  | "novel.purge"
  | "novel.cover_set"
  | "novel.cover_removed"
  | "series.create"
  | "series.update"
  | "series.reorder"
  | "series.archive"
  | "series.unarchive"
  | "series.trash"
  | "series.untrash"
  | "series.purge"
  | "series.cover_set"
  | "series.cover_removed"
  | "library.move"
  | "structure.create"
  | "structure.update"
  | "scene.details_restore"
  | "structure.move"
  | "structure.duplicate"
  | "structure.split"
  | "structure.archive"
  | "structure.unarchive"
  | "structure.template_applied"
  | "structure.outline_created"
  | "label.create"
  | "label.update"
  | "label.delete"
  | "template.create"
  | "template.delete"
  | "manuscript.checkpoint"
  | "manuscript.restore"
  | "manuscript.split"
  | "manuscript.export"
  | "codex.create"
  | "codex.update"
  | "codex.archive"
  | "codex.unarchive"
  | "codex.trash"
  | "codex.restore"
  | "codex.checkpoint"
  | "codex.revision_restore"
  | "codex.scope_change"
  | "codex.tag_create"
  | "codex.tag_update"
  | "codex.tag_delete"
  | "codex.field_create"
  | "codex.field_update"
  | "codex.field_delete"
  | "chronology.calendar_create"
  | "chronology.calendar_update"
  | "chronology.calendar_delete"
  | "chronology.event_create"
  | "chronology.event_update"
  | "chronology.event_lifecycle"
  | "atlas.layer_create"
  | "atlas.layer_update"
  | "atlas.layer_order"
  | "atlas.layer_delete"
  | "atlas.feature_create"
  | "atlas.feature_update"
  | "atlas.feature_delete"
  | "codex.relation_create"
  | "codex.relation_update"
  | "codex.relation_delete"
  | "codex.progression_create"
  | "codex.progression_update"
  | "codex.membership_resolve"
  | "codex.thumbnail_set"
  | "snippet.create"
  | "snippet.update"
  | "snippet.archive"
  | "snippet.unarchive"
  | "snippet.trash"
  | "snippet.restore"
  | "snippet.checkpoint"
  | "snippet.revision_restore"
  | "snippet.export"
  | "bundle.export"
  | "bundle.import"
  | "ai.connection_create"
  | "ai.connection_update"
  | "ai.connection_archive"
  | "ai.models_refresh"
  | "ai.model_update"
  | "ai.collection_change"
  | "ai.persona_model"
  | "asset.library_upload"
  | "asset.library_update"
  | "asset.library_lifecycle"
  | "asset.library_link"
  | "research.upload"
  | "research.update"
  | "research.lifecycle"
  | "research.link"
  | "research.extract"
  | "workspace.storage_quota"
  | "ai.run_start"
  | "ai.run_finish"
  | "ai.run_outcome"
  | "meaning.on"
  | "meaning.off"
  | "check.start"
  | "check.pause"
  | "check.resume"
  | "check.delete"
  | "check.finding_mark"
  | "chat.thread_change"
  | "chat.thread_delete"
  | "extract.commit"
  | "import.commit"
  | "project.export"
  | "part.purge"
  | "workspace.retention_change"
  | "revisions.prune"
  | "prompt.change"
  | "prompt.default";

export type AuditMetadata = Record<string, string | number | boolean | null>;

const FORBIDDEN_KEY = /pass|token|secret|cookie|key|content|doc|text|prompt|body|email/i;
const MAX_VALUE_LENGTH = 200;
const MAX_KEYS = 20;

export function sanitizeAuditMetadata(metadata: AuditMetadata): AuditMetadata {
  const entries = Object.entries(metadata);
  if (entries.length > MAX_KEYS) throw new Error("Audit metadata has too many keys.");
  for (const [key, value] of entries) {
    if (FORBIDDEN_KEY.test(key)) {
      throw new Error(`Audit metadata key "${key}" is not allowed (may carry sensitive data).`);
    }
    const kind = typeof value;
    if (value !== null && kind !== "string" && kind !== "number" && kind !== "boolean") {
      throw new Error(`Audit metadata value for "${key}" must be a primitive.`);
    }
    if (typeof value === "string" && value.length > MAX_VALUE_LENGTH) {
      throw new Error(`Audit metadata value for "${key}" is too long.`);
    }
  }
  return { ...metadata };
}

export interface AuditInput {
  actorId: string | null;
  action: AuditAction;
  objectType?: string | undefined;
  objectId?: string | undefined;
  requestId?: string | undefined;
  metadata?: AuditMetadata;
}

export async function recordAudit(client: Db | Tx, input: AuditInput): Promise<void> {
  await client.auditEvent.create({
    data: {
      id: newId(),
      actorId: input.actorId,
      action: input.action,
      objectType: input.objectType ?? null,
      objectId: input.objectId ?? null,
      requestId: input.requestId ?? null,
      metadata: sanitizeAuditMetadata(input.metadata ?? {}),
    },
  });
}
