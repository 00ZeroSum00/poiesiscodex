import "server-only";
import { notFound } from "@/server/http/errors.ts";

// Central authorization (FND-009). Every service method takes an Actor and asks `can`
// before reading or writing. Inaccessible objects raise the same 404 as missing ones.
// Phase 1 covers users and workspaces. Phase 2 adds library objects (novels, series,
// assets): each is resolved to its workspace by the service and checked here. Later
// phases add per-project grants (Phase 12) without changing callers.

export type UserRole = "owner" | "member";
export type MembershipRole = "owner" | "editor" | "viewer";

export interface Actor {
  userId: string;
  role: UserRole;
  sessionId: string;
  /** The workspace the actor is working in, with their membership role in it. */
  workspace: { id: string; role: MembershipRole } | null;
}

export type Action =
  | "user.read"
  | "user.update"
  | "preferences.read"
  | "preferences.update"
  | "workspace.read"
  | "workspace.update"
  | "audit.read"
  | "system.read"
  | "library.read"
  | "library.write"
  | "library.purge"
  | "asset.read"
  | "asset.write"
  /** Add, change and remove AI connections, models and collections (ADR-084). */
  | "ai.manage"
  /** Run models and read one's own runs. */
  | "ai.use";

/** A library object, already resolved to the workspace it belongs to. */
export interface ScopedObject {
  type: "novel" | "series" | "asset";
  id: string;
  workspaceId: string;
}

export type Resource =
  { type: "user"; id: string } | { type: "workspace"; id: string } | ScopedObject;

const LIBRARY_ROLES_FOR: Record<
  "library.read" | "library.write" | "library.purge" | "asset.read" | "asset.write",
  MembershipRole[]
> = {
  "library.read": ["owner", "editor", "viewer"],
  "asset.read": ["owner", "editor", "viewer"],
  "library.write": ["owner", "editor"],
  "asset.write": ["owner", "editor"],
  // Permanent deletion is irreversible: workspace owner only.
  "library.purge": ["owner"],
};

function inWorkspace(actor: Actor, workspaceId: string, roles: MembershipRole[]): boolean {
  return (
    actor.workspace !== null &&
    actor.workspace.id === workspaceId &&
    roles.includes(actor.workspace.role)
  );
}

const WORKSPACE_ROLES_FOR: Record<"workspace.read" | "workspace.update", MembershipRole[]> = {
  "workspace.read": ["owner", "editor", "viewer"],
  "workspace.update": ["owner", "editor"],
};

export function can(actor: Actor, action: Action, resource: Resource): boolean {
  switch (action) {
    case "user.read":
    case "user.update":
    case "preferences.read":
    case "preferences.update":
      // A user's own account and preferences only.
      return resource.type === "user" && resource.id === actor.userId;
    case "workspace.read":
    case "workspace.update":
      return (
        resource.type === "workspace" &&
        actor.workspace !== null &&
        actor.workspace.id === resource.id &&
        WORKSPACE_ROLES_FOR[action].includes(actor.workspace.role)
      );
    case "audit.read":
    case "system.read":
      // The instance owner, in their own workspace: audit and the server's status (P16-01).
      return (
        resource.type === "workspace" &&
        actor.role === "owner" &&
        actor.workspace?.id === resource.id &&
        actor.workspace.role === "owner"
      );
    case "library.read":
    case "library.write":
    case "library.purge": {
      // Listing and creating act on the workspace; everything else on one object in it.
      const workspaceId =
        resource.type === "workspace"
          ? resource.id
          : resource.type === "novel" || resource.type === "series"
            ? resource.workspaceId
            : null;
      return workspaceId !== null && inWorkspace(actor, workspaceId, LIBRARY_ROLES_FOR[action]);
    }
    case "ai.manage":
      return resource.type === "workspace" && inWorkspace(actor, resource.id, ["owner"]);
    case "ai.use":
      return resource.type === "workspace" && inWorkspace(actor, resource.id, ["owner", "editor"]);
    case "asset.read":
    case "asset.write":
      return (
        resource.type === "asset" &&
        inWorkspace(actor, resource.workspaceId, LIBRARY_ROLES_FOR[action])
      );
  }
}

/** Throws a 404 (never 403) when the actor may not act on the resource. */
export function assertCan(actor: Actor, action: Action, resource: Resource): void {
  if (!can(actor, action, resource)) throw notFound();
}
