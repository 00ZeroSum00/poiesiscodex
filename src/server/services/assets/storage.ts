import "server-only";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { serverEnv } from "@/server/env.ts";

// Asset files on disk (FND-021). The paths are computed at run time; `turbopackIgnore` keeps
// the build's file tracing from matching them against local data folders and copying stored
// files into the server output. Paths are built only from validated UUIDs and a fixed
// list of variant names, never from anything the client sends, and are checked to stay
// inside ASSET_ROOT. Layout: ASSET_ROOT/<workspaceId>/<key[0..2]>/<storageKey>/<variant>.

export const VARIANTS = ["original", "cover", "thumb", "preview"] as const;
export type Variant = (typeof VARIANTS)[number];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isVariant(value: string): value is Variant {
  return (VARIANTS as readonly string[]).includes(value);
}

export function assetRoot(): string {
  return path.resolve(/* turbopackIgnore: true */ serverEnv().ASSET_ROOT);
}

export function assetDir(workspaceId: string, storageKey: string, root = assetRoot()): string {
  if (!UUID.test(workspaceId) || !UUID.test(storageKey)) {
    throw new Error("Asset paths are built from UUIDs only.");
  }
  const dir = path.resolve(
    /* turbopackIgnore: true */ root,
    workspaceId,
    storageKey.slice(0, 2),
    storageKey,
  );
  if (!dir.startsWith(root + path.sep)) throw new Error("Asset path escapes the asset root.");
  return dir;
}

export function variantPath(dir: string, variant: Variant): string {
  return path.join(/* turbopackIgnore: true */ dir, `${variant}.webp`);
}

/** Refuses to follow a symlink anywhere between the asset root and the target. */
async function assertNoSymlinks(root: string, target: string): Promise<void> {
  const relative = path.relative(root, target);
  let current = root;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    const info = await lstat(current).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    });
    if (info?.isSymbolicLink()) throw new Error("Refusing to use a symlinked asset path.");
  }
}

/** Writes a new temporary file; if that fails (a full disk), removes what was written. */
async function writeTemp(temp: string, data: Buffer): Promise<void> {
  try {
    await writeFile(temp, data, { flag: "wx" });
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** Writes each file to a temporary name and renames it, so readers never see half a file. */
export async function writeVariants(
  workspaceId: string,
  storageKey: string,
  files: Partial<Record<Variant, Buffer>>,
): Promise<void> {
  const root = assetRoot();
  const dir = assetDir(workspaceId, storageKey, root);
  await mkdir(dir, { recursive: true });
  await assertNoSymlinks(root, dir);
  for (const [variant, data] of Object.entries(files) as [Variant, Buffer][]) {
    const final = variantPath(dir, variant);
    const temp = path.join(dir, `.${variant}.${randomUUID()}.tmp`);
    await writeTemp(temp, data);
    await rename(temp, final);
  }
}

export async function readVariant(
  workspaceId: string,
  storageKey: string,
  variant: Variant,
): Promise<Buffer | null> {
  const root = assetRoot();
  const file = variantPath(assetDir(workspaceId, storageKey, root), variant);
  await assertNoSymlinks(root, file);
  try {
    return await readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Import originals (ADR-109) are kept as uploaded, beside the image variants, never served as images. */
function sourcePath(dir: string): string {
  return path.join(/* turbopackIgnore: true */ dir, "source.bin");
}

export async function writeSource(
  workspaceId: string,
  storageKey: string,
  data: Buffer,
): Promise<void> {
  const root = assetRoot();
  const dir = assetDir(workspaceId, storageKey, root);
  await mkdir(dir, { recursive: true });
  await assertNoSymlinks(root, dir);
  const temp = path.join(dir, `.source.${randomUUID()}.tmp`);
  await writeTemp(temp, data);
  await rename(temp, sourcePath(dir));
}

export async function readSource(workspaceId: string, storageKey: string): Promise<Buffer | null> {
  const root = assetRoot();
  const file = sourcePath(assetDir(workspaceId, storageKey, root));
  await assertNoSymlinks(root, file);
  try {
    return await readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function removeAssetFiles(workspaceId: string, storageKey: string): Promise<void> {
  const root = assetRoot();
  const dir = assetDir(workspaceId, storageKey, root);
  await assertNoSymlinks(root, dir);
  await rm(dir, { recursive: true, force: true });
}
