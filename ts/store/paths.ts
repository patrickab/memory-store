/** Path validation and resolution: segments, root, memory_stores, declared targets of reads and writes. */
import { lstat, readFile, readlink, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { MemoryStoreError } from "../util.ts";

export const MARKER = ".memory_store";
export const LOCKS_DIR = ".locks";
const SEGMENT = /^[A-Za-z0-9._-]+$/;

/** Options of every store call. */
export interface StoreOptions { root?: string }

function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return join(homedir(), path.slice(2));
  return path;
}

const REAL_ROOT = join(homedir(), ".pi", "memory_store");

function isTestRun(): boolean {
  return process.env.NODE_ENV === "test";
}

/** Refuse the real root in a test run, so a test cannot write into it by missing its own root. */
function refuseRealRootInTestRun(root: string): string {
  if (isTestRun() && resolve(root) === REAL_ROOT) {
    throw new MemoryStoreError(
      "refused",
      `the real root ${REAL_ROOT} is refused in a test run: a test must pass its own root (options.root, --root or MEMORY_STORE_ROOT)`,
    );
  }
  return root;
}

export function defaultRoot(): string {
  const env = process.env.MEMORY_STORE_ROOT;
  return refuseRealRootInTestRun(env ? expandHome(env) : REAL_ROOT);
}

export function resolveRoot(root: string | undefined): string {
  return root !== undefined ? refuseRealRootInTestRun(expandHome(root)) : defaultRoot();
}

/** A value as an error message shows it: JSON, `undefined` when absent. */
export function shown(value: unknown): string {
  return JSON.stringify(value) ?? "undefined";
}

/** Split a relative `/` path into validated segments; leading-dot segments cannot be addressed. */
export function splitPath(path: unknown): string[] {
  if (typeof path !== "string" || !path) {
    throw new MemoryStoreError("invalid_path", `path must be a non-empty string: ${shown(path)}`);
  }
  if (path.startsWith("/")) throw new MemoryStoreError("invalid_path", `absolute paths are not allowed: ${path}`);
  const segments = path.split("/");
  for (const segment of segments) {
    if (!SEGMENT.test(segment) || segment.startsWith(".")) {
      throw new MemoryStoreError("invalid_path", `invalid segment ${shown(segment)} in ${path}`);
    }
  }
  return segments;
}

export async function isFile(path: string): Promise<boolean> {
  return stat(path).then((stats) => stats.isFile(), () => false);
}

export async function isDirectory(path: string): Promise<boolean> {
  return stat(path).then((stats) => stats.isDirectory(), () => false);
}

export async function isMemoryStore(folder: string): Promise<boolean> {
  return isFile(join(folder, MARKER));
}

function isAbsentError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** A non-strict resolve: symlinks resolved for the existing part, the rest appended as written. */
async function resolveLoosely(path: string): Promise<string> {
  const absolute = resolve(path);
  try {
    return await realpath(absolute);
  } catch (error) {
    if (!isAbsentError(error)) throw error;
  }
  const parent = dirname(absolute);
  const isDanglingLink = await lstat(absolute).then((stats) => stats.isSymbolicLink(), () => false);
  if (isDanglingLink) return resolveLoosely(resolve(parent, await readlink(absolute)));
  if (parent === absolute) return absolute;
  return join(await resolveLoosely(parent), basename(absolute));
}

/** `path` unchanged; refuses it when symlinks take it out of the (resolved) root. */
export async function insideRoot(root: string, path: string): Promise<string> {
  const resolvedPath = await resolveLoosely(path);
  const resolvedRoot = await resolveLoosely(root);
  const isInside = resolvedPath === resolvedRoot || resolvedPath.startsWith(resolvedRoot.endsWith(sep) ? resolvedRoot : resolvedRoot + sep);
  if (!isInside) throw new MemoryStoreError("invalid_path", `${relative(root, path)} leaves the root through a symlink`);
  return path;
}

export async function storeDir(root: string, memoryStore: string): Promise<string> {
  const folder = await insideRoot(root, join(root, ...splitPath(memoryStore)));
  if (!(await isMemoryStore(folder))) {
    throw new MemoryStoreError("memory_store_missing", `no memory_store at ${memoryStore}`);
  }
  return folder;
}

/** The marker's JSON object; memory_store_missing without a marker, corrupt when it is no JSON object. */
async function readMarker(store: string): Promise<Record<string, unknown>> {
  const marker = join(store, MARKER);
  let text: string;
  try {
    text = await readFile(marker, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new MemoryStoreError("memory_store_missing", `no marker in ${store}`);
    }
    throw error;
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new MemoryStoreError("corrupt", `${marker}: invalid JSON: ${(error as Error).message}`);
  }
  const isObject = typeof data === "object" && data !== null && !Array.isArray(data);
  if (!isObject) throw new MemoryStoreError("corrupt", `${marker}: must be a JSON object`);
  return data as Record<string, unknown>;
}

export async function readDirectories(store: string): Promise<string[]> {
  const directories = (await readMarker(store)).directories;
  const isStringList = Array.isArray(directories) && directories.every((directory) => typeof directory === "string");
  if (!isStringList) throw new MemoryStoreError("corrupt", `${join(store, MARKER)}: 'directories' must be a list of strings`);
  return directories;
}

/** Whether the marker holds `"brainstorm": true`; a corrupt or vanished marker reads as unmarked so a listing still succeeds. */
export async function isBrainstorm(store: string): Promise<boolean> {
  try {
    return (await readMarker(store)).brainstorm === true;
  } catch (error) {
    const isUnmarked = error instanceof MemoryStoreError && (error.code === "corrupt" || error.code === "memory_store_missing");
    if (isUnmarked) return false;
    throw error;
  }
}

export function isDocument(path: string): boolean {
  return path.endsWith(".md");
}

/** File of a memory (`<path>.json`) or a document (`<path>`, ends `.md`). */
export function targetFile(store: string, segments: readonly string[]): string {
  const last = segments[segments.length - 1]!;
  if (last.endsWith(".md")) return join(store, ...segments);
  return join(store, ...segments.slice(0, -1), `${last}.json`);
}

/** Reads and writes reach the memory_store top level or a declared directory, never through a nested memory_store. */
export async function checkDeclared(store: string, segments: readonly string[]): Promise<void> {
  if (segments.length === 1) return;
  const first = segments[0]!;
  if (!(await readDirectories(store)).includes(first)) {
    throw new MemoryStoreError("undeclared_directory", `${first} is not a declared directory`);
  }
  let folder = store;
  for (const segment of segments.slice(0, -1)) {
    folder = join(folder, segment);
    if (await isMemoryStore(folder)) {
      throw new MemoryStoreError("undeclared_directory", `${relative(store, folder)} is a nested memory_store`);
    }
  }
}
