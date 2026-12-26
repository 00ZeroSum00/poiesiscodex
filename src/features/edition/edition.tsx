"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { Edition } from "@/shared/system/edition.ts";

// Which edition this is (ADR-157). In the Windows edition the program itself signs in, keeps
// the server and knows the folders, so the app hides what only makes sense in a browser.

const EditionContext = createContext<Edition>("server");
export const EditionProvider = EditionContext.Provider;
export const useEdition = (): Edition => useContext(EditionContext);

export interface PinState {
  set: boolean;
  /** Minutes without use after which the PIN is asked again; null: never. */
  lockAfter: number | null;
}

export interface UpdateState {
  on: boolean;
  installed: string;
  newer: string | null;
  /** The notice about it was put away. */
  put: boolean;
}

export type FolderKind = "books" | "backups";

export interface BackupItem {
  id: string;
  createdAt: string;
  appVersion: string;
  purpose: "routine" | "pre-upgrade" | "pre-recover";
  from: "these" | "windows" | "docker";
  bytes: number;
  /** Why it can't be restored here. */
  problem: string | null;
}

export interface BackupState {
  backingUp: boolean;
  problem: string | null;
  backups: BackupItem[];
  /** Another folder the person chose to restore from. */
  elsewhere: { folder: string; backups: BackupItem[] } | null;
  /** Left where books or backups were before they were moved. */
  oldCopies: { kind: FolderKind; folder: string }[];
}

/** What the Windows program offers to its own window (desktop/src/ui/preload.cjs). */
export interface DesktopBridge {
  folders: () => Promise<{ books: string | null; backups: string | null }>;
  openFolder: (kind: FolderKind) => Promise<boolean>;
  backups: () => Promise<BackupState>;
  backUp: () => Promise<BackupState>;
  /** The person picks a folder in a window of Windows. */
  findBackups: () => Promise<BackupState>;
  /** The program closes the page, restores, and opens the app again. */
  restore: (id: string) => Promise<boolean>;
  chooseMove: (
    kind: FolderKind,
  ) => Promise<{ folder: string | null; problem: string | null; notes: string[] } | null>;
  /** To the place chosen last. For books the page is closed meanwhile. */
  move: (kind: FolderKind) => Promise<{ problem: string | null }>;
  oldCopy: (
    at: number,
    what: "delete" | "keep",
  ) => Promise<BackupState & { failed: string | null }>;
  /** Whether spelling is checked (English, US), after changing it if asked to. */
  checkSpelling: (on?: boolean) => Promise<boolean>;
  /** Whether a newer version is looked for, after changing it if asked to. */
  updates: (on?: boolean) => Promise<UpdateState>;
  /** Puts the notice away until there is a version after this one. */
  updateLater: () => Promise<void>;
  /** In the person's browser; the address is fixed in the program. */
  openDownloadPage: () => Promise<void>;
  /** Returns how to stop listening. */
  onUpdates: (show: (state: UpdateState) => void) => () => void;
  /** Whether it starts with Windows, after changing it if asked to; null: not installed. */
  startWithWindows: (on?: boolean) => Promise<boolean | null>;
  /** Opens the folder with the licences of PoiesisCodex and its parts. */
  openLicences: () => Promise<boolean>;
  /** Asks the person in a window of the program; resolves to what then applies. */
  setCloudAi: (on: boolean) => Promise<boolean>;
  pinState: () => Promise<PinState>;
  /** The present PIN, or "" when there is none. The code is shown once. */
  setPin: (
    present: string,
    pin: string,
  ) => Promise<{ done: boolean; wait: number; code: string | null }>;
  removePin: (present: string) => Promise<{ done: boolean; wait: number }>;
  setLockAfter: (minutes: number | null) => Promise<PinState>;
  saveCode: (code: string) => Promise<boolean>;
  lockNow: () => Promise<boolean>;
}

export function desktopBridge(): DesktopBridge | null {
  return (window as { poiesisDesktop?: DesktopBridge }).poiesisDesktop ?? null;
}

const PIN_CHANGED = "poiesis-pin-changed";
/** Tells every part of the page that shows the PIN's state. */
export const notePinChanged = () => window.dispatchEvent(new Event(PIN_CHANGED));

/** Null in a browser and until known. Looked at again when the window comes back. */
export function usePinState(): PinState | null {
  const [state, setState] = useState<PinState | null>(null);
  const load = useCallback(() => {
    if (document.visibilityState === "hidden") return;
    void desktopBridge()
      ?.pinState()
      .then(setState, () => undefined);
  }, []);
  useEffect(() => {
    load();
    window.addEventListener(PIN_CHANGED, load);
    document.addEventListener("visibilitychange", load);
    return () => {
      window.removeEventListener(PIN_CHANGED, load);
      document.removeEventListener("visibilitychange", load);
    };
  }, [load]);
  return state;
}

/** Null in a browser and until known. */
export function useUpdates(): UpdateState | null {
  const [state, setState] = useState<UpdateState | null>(null);
  useEffect(() => {
    const bridge = desktopBridge();
    if (!bridge) return;
    void bridge.updates().then(setState, () => undefined);
    return bridge.onUpdates(setState);
  }, []);
  return state;
}
