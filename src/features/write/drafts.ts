import { openDB, type IDBPDatabase } from "idb";
import type { DocJson } from "@/shared/editor/schema.ts";
import type { EntryUpdate } from "@/shared/schemas/codex.ts";

// Pending drafts kept on this device (MAN-018, ADR-052). Every edit is written here shortly
// after it is made and before it is sent; the copy is removed only after the server has
// confirmed exactly that text. If the tab, the browser or the server dies mid-save, the
// draft is found on the next visit and sent again. One database per signed-in user, so a
// shared computer never mixes two people's drafts.

export interface Draft {
  sceneId: string;
  novelId: string;
  doc: DocJson;
  /** For a Codex entry ("entry:<id>"): the changed fields, instead of `doc`. */
  patch?: Omit<EntryUpdate, "expectedVersion">;
  /** The content version the edit was based on. */
  baseVersion: number;
  /** The tab that made the edit (lets the server recognise a repeated save). */
  clientId: string;
  updatedAt: string;
}

export interface DraftStore {
  get(sceneId: string): Promise<Draft | undefined>;
  put(draft: Draft): Promise<void>;
  delete(sceneId: string): Promise<void>;
  list(novelId: string): Promise<Draft[]>;
  /** False when the browser refused storage (private windows): drafts live in memory only. */
  readonly persistent: boolean;
}

const STORE = "drafts";

export function memoryDraftStore(): DraftStore {
  const map = new Map<string, Draft>();
  return {
    persistent: false,
    get: (sceneId) => Promise.resolve(map.get(sceneId)),
    put: (draft) => {
      map.set(draft.sceneId, structuredClone(draft));
      return Promise.resolve();
    },
    delete: (sceneId) => {
      map.delete(sceneId);
      return Promise.resolve();
    },
    list: (novelId) => Promise.resolve([...map.values()].filter((d) => d.novelId === novelId)),
  };
}

export async function openDraftStore(userId: string): Promise<DraftStore> {
  let db: IDBPDatabase;
  try {
    db = await openDB(`poiesis-drafts:${userId}`, 1, {
      upgrade(database) {
        const store = database.createObjectStore(STORE, { keyPath: "sceneId" });
        store.createIndex("novelId", "novelId");
      },
    });
  } catch {
    return memoryDraftStore();
  }
  return {
    persistent: true,
    get: async (sceneId) => (await db.get(STORE, sceneId)) as Draft | undefined,
    put: async (draft) => {
      await db.put(STORE, draft);
    },
    delete: async (sceneId) => {
      await db.delete(STORE, sceneId);
    },
    list: async (novelId) => (await db.getAllFromIndex(STORE, "novelId", novelId)) as Draft[],
  };
}
