// Save indicator state machine labels (DESIGN §6, ARCHITECTURE §3). "Saved" is only ever
// shown after the server acknowledges a write.
export type SaveState = "idle" | "dirty" | "saving" | "saved" | "offline" | "conflict" | "error";

export type SaveTone = "neutral" | "ok" | "warn" | "danger";

export const SAVE_STATE_COPY: Record<SaveState, { label: string; tone: SaveTone }> = {
  idle: { label: "", tone: "neutral" },
  dirty: { label: "Unsaved changes", tone: "warn" },
  saving: { label: "Saving…", tone: "neutral" },
  saved: { label: "Saved", tone: "ok" },
  offline: { label: "Offline — kept on this device", tone: "warn" },
  conflict: { label: "Conflict — review", tone: "danger" },
  error: { label: "Couldn't save — retry", tone: "danger" },
};
