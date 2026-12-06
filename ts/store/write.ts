/** The mutating store operations: create, apply ops, move (port of src/memory_store/store.py:145-175, :304-453).
 *
 * Every operation runs under the one pid lock of its root (`<root>/.locks/root.pidlock`); there are no per-file locks.
 */
import { chmod, mkdir, rename, stat } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { withLock } from "../lock.ts";
import { type ErrorCode, MemoryStoreError, writeAtomic } from "../util.ts";
import { dumpJson, dumpMemory, FACT_KEYS, loadMemory, type MemoryFact, type MemoryFile, newId, timestamp } from "./memory.ts";
import {
  checkWritable,
  insideRoot,
  isDocument,
  LOCKS_DIR,
  MARKER,
  readDirectories,
  resolveRoot,
  type StoreOptions,
  splitPath,
  storeDir,
  targetFile,
} from "./paths.ts";

const STORE_LOCK_WAIT_MS = 30_000;
const ROOT_LOCK_NAME = "root.pidlock";
const DIRECTORY_MODE = 0o700;
const FILE_MODE = 0o600;
const OPS = ["add", "update", "retire", "describe", "write_doc"] as const;

export interface CreatedMemoryStore { memoryStore: string; directories: string[] }

export type MemoryOp =
  | { op: "add"; path: string; text: string; description?: string }
  | { op: "update"; path: string; id: string; text: string; description?: string }
  | { op: "retire"; path: string; id: string; description?: string }
  | { op: "describe"; path: string; description: string }
  | { op: "write_doc"; path: string; text: string };

export type MemoryOpResult =
  | { ok: true; op: MemoryOp["op"]; path: string; id?: string }
  | { ok: false; op: unknown; path: unknown; error: ErrorCode; message: string };

/** An op that passed `opTarget`: its fields have the types the op name needs. */
interface ValidOp {
  op: MemoryOp["op"];
  path: string;
  text?: string;
  id?: string;
  description?: string;
}

/** Tail of the queue of this process's callers per lock path. */
const lockQueues = new Map<string, Promise<unknown>>();

/** Runs `act` holding the root lock; callers of this process are queued since the pid lock is per process. */
async function withRootLock<T>(root: string, act: () => Promise<T>): Promise<T> {
  const locksDir = join(root, LOCKS_DIR);
  await mkdir(locksDir, { recursive: true, mode: DIRECTORY_MODE });
  const lockPath = join(locksDir, ROOT_LOCK_NAME);
  const busy = `the memory store root ${root} is locked by another writer`;
  const previous = lockQueues.get(lockPath) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(() => withLock(lockPath, busy, STORE_LOCK_WAIT_MS, act));
  const tail = run.catch(() => undefined);
  lockQueues.set(lockPath, tail);
  try {
    return await run;
  } finally {
    if (lockQueues.get(lockPath) === tail) lockQueues.delete(lockPath);
  }
}

function hasErrorCode(error: unknown, ...codes: string[]): boolean {
  return error instanceof Error && codes.includes((error as NodeJS.ErrnoException).code ?? "");
}

/** A file-system error (string `code`) that is no MemoryStoreError. */
function isFileSystemError(error: unknown): error is NodeJS.ErrnoException {
  const isErrno = error instanceof Error && typeof (error as NodeJS.ErrnoException).code === "string";
  return isErrno && !(error instanceof MemoryStoreError);
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (hasErrorCode(error, "ENOENT", "ENOTDIR")) return false;
    throw error;
  }
}

/** Idempotent: creates the memory_store with its parents, declares `directories` in addition to the declared ones. */
export async function createMemoryStore(
  memoryStore: string,
  directories: readonly string[] = [],
  options: StoreOptions = {},
): Promise<CreatedMemoryStore> {
  const root = resolveRoot(options.root);
  const segments = splitPath(memoryStore);
  for (const directory of directories) {
    if (splitPath(directory).length !== 1) {
      throw new MemoryStoreError("invalid_path", `a directory is one path segment: ${directory}`);
    }
  }
  const createdRoot = await mkdir(root, { recursive: true, mode: DIRECTORY_MODE });
  if (createdRoot !== undefined) await chmod(root, DIRECTORY_MODE);
  return withRootLock(root, () => createLocked(root, segments, directories));
}

async function createLocked(root: string, segments: string[], directories: readonly string[]): Promise<CreatedMemoryStore> {
  const memoryStore = segments.join("/");
  const store = await insideRoot(root, join(root, ...segments));
  try {
    await mkdir(store, { recursive: true, mode: DIRECTORY_MODE });
  } catch (error) {
    if (hasErrorCode(error, "EEXIST", "ENOTDIR")) {
      throw new MemoryStoreError("invalid_path", `${memoryStore} collides with an existing file`);
    }
    throw error;
  }
  const marker = join(store, MARKER);
  const existing = (await exists(marker)) ? await readDirectories(store) : null;
  const declared = [...new Set([...(existing ?? []), ...directories])].sort();
  for (const directory of declared) await createDeclaredDirectory(store, directory);
  const isChanged = existing === null || existing.join("\n") !== declared.join("\n");
  if (isChanged) await writeAtomic(marker, dumpJson({ directories: declared }), FILE_MODE);
  return { memoryStore, directories: declared };
}

async function createDeclaredDirectory(store: string, directory: string): Promise<void> {
  const folder = join(store, directory);
  try {
    await mkdir(folder, { mode: DIRECTORY_MODE });
  } catch (error) {
    if (!hasErrorCode(error, "EEXIST")) throw error;
    const stats = await stat(folder).catch(() => null);
    if (!stats?.isDirectory()) throw new MemoryStoreError("invalid_path", `${directory} collides with an existing file`);
  }
}

/** The op's value at `key`; invalid_op when present and no string. (_optional_str) */
function optionalString(op: Record<string, unknown>, key: string): string | undefined {
  const value = op[key];
  if (value !== undefined && value !== null && typeof value !== "string") {
    throw new MemoryStoreError("invalid_op", `${key} must be a string`);
  }
  return value ?? undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOpName(name: unknown): name is ValidOp["op"] {
  return typeof name === "string" && (OPS as readonly string[]).includes(name);
}

/** Validates one op and returns the file it writes. (_op_target) */
async function opTarget(root: string, store: string, op: unknown): Promise<string> {
  if (!isPlainObject(op)) throw new MemoryStoreError("invalid_op", "an op must be an object");
  const name = op.op;
  if (!isOpName(name)) {
    const shownName = typeof name === "string" ? `'${name}'` : String(name ?? "None");
    throw new MemoryStoreError("invalid_op", `unknown op ${shownName}; expected one of ${OPS.join(", ")}`);
  }
  const segments = splitPath(op.path);
  const path = op.path as string;
  if ((name === "write_doc") !== isDocument(path)) {
    const kind = name === "write_doc" ? "write_doc needs a .md document path" : `${name} needs a memory path (no .md)`;
    throw new MemoryStoreError("invalid_path", `${kind}: ${path}`);
  }
  const text = optionalString(op, "text");
  const id = optionalString(op, "id");
  const description = optionalString(op, "description");
  if ((name === "add" || name === "update") && !text) {
    throw new MemoryStoreError("invalid_op", `${name} needs a non-empty text`);
  }
  if (name === "write_doc" && text === undefined) throw new MemoryStoreError("invalid_op", "write_doc needs text");
  if ((name === "update" || name === "retire") && !id) throw new MemoryStoreError("invalid_op", `${name} needs an id`);
  if (name === "add" && id !== undefined) throw new MemoryStoreError("invalid_op", "add takes no id; ids are generated");
  if (name === "describe" && !description) {
    throw new MemoryStoreError("invalid_op", "describe needs a non-empty description");
  }
  await checkWritable(store, segments);
  return insideRoot(root, targetFile(store, segments));
}

function newFact(id: string, text: string, created: string, now: string): MemoryFact {
  const empty = Object.fromEntries(FACT_KEYS.map((key) => [key, null]));
  return { ...empty, id, text, created, updated: now };
}

/** Applies add/update/retire/describe to `memory` (null when missing); returns the memory and the result's id. (_apply_fact_op) */
function applyFactOp(memory: MemoryFile | null, op: ValidOp, now: string): { memory: MemoryFile; id?: string } {
  const { op: name, path, description } = op;
  if (memory === null) {
    if (name !== "add") throw new MemoryStoreError("not_found", `no memory ${path}`);
    if (!description) throw new MemoryStoreError("invalid_op", `add creates ${path}; description required`);
    memory = { description, facts: [] };
  }
  const facts = memory.facts;
  let id: string | undefined;
  if (name === "add") {
    id = newId(facts);
    facts.push(newFact(id, op.text as string, now, now));
  } else if (name !== "describe") {
    const fact = facts.find((candidate) => candidate.id === op.id);
    if (fact === undefined) throw new MemoryStoreError("not_found", `no fact ${op.id} in ${path}`);
    if (fact.retired) throw new MemoryStoreError("retired", `fact ${op.id} in ${path} is retired`);
    id = fact.id;
    if (name === "update") {
      id = newId(facts);
      facts.push(newFact(id, op.text as string, fact.created || now, now));
      fact.superseded_by = id;
    }
    fact.retired = now;
  }
  if (description) memory.description = description;
  return { memory, id };
}

/** The failure result of `op`; op and path are its raw values, null when absent or `op` is no object. (_failure) */
function failure(op: unknown, error: MemoryStoreError): MemoryOpResult {
  const fields = isPlainObject(op) ? op : {};
  return { ok: false, op: fields.op ?? null, path: fields.path ?? null, error: error.code, message: error.message };
}

/** Applies the ops of one file, fills `results`; returns the new file text or null when nothing changed. (_apply_to_file) */
async function applyToFile(file: string, fileOps: ValidOp[], results: MemoryOpResult[], indexes: number[]): Promise<string | null> {
  if (isDocument(file)) {
    fileOps.forEach((op, position) => {
      results[indexes[position]!] = { ok: true, op: "write_doc", path: op.path };
    });
    return fileOps.at(-1)!.text as string;
  }
  let memory: MemoryFile | null;
  try {
    memory = await loadMemory(file);
  } catch (error) {
    if (!(error instanceof MemoryStoreError)) throw error;
    fileOps.forEach((op, position) => {
      results[indexes[position]!] = failure(op, error);
    });
    return null;
  }
  const now = timestamp();
  let isChanged = false;
  fileOps.forEach((op, position) => {
    const index = indexes[position]!;
    try {
      const applied = applyFactOp(memory, op, now);
      memory = applied.memory;
      results[index] = applied.id === undefined
        ? { ok: true, op: op.op, path: op.path }
        : { ok: true, op: op.op, path: op.path, id: applied.id };
      isChanged = true;
    } catch (error) {
      if (!(error instanceof MemoryStoreError)) throw error;
      results[index] = failure(op, error);
    }
  });
  return isChanged && memory !== null ? dumpMemory(memory) : null;
}

/** One result per op, in the order of `ops`; `ops` is unvalidated input. (apply_memory_ops) */
export async function applyMemoryOps(
  memoryStore: string,
  ops: readonly unknown[],
  options: StoreOptions = {},
): Promise<MemoryOpResult[]> {
  const root = resolveRoot(options.root);
  await storeDir(root, memoryStore); // memory_store_missing before the root lock creates .locks
  return withRootLock(root, async () => applyLocked(root, await storeDir(root, memoryStore), ops));
}

async function applyLocked(root: string, store: string, ops: readonly unknown[]): Promise<MemoryOpResult[]> {
  const results: MemoryOpResult[] = new Array(ops.length);
  const indexesByFile = new Map<string, number[]>();
  for (const [index, op] of ops.entries()) {
    try {
      const file = await opTarget(root, store, op);
      indexesByFile.set(file, [...(indexesByFile.get(file) ?? []), index]);
    } catch (error) {
      if (!(error instanceof MemoryStoreError)) throw error;
      results[index] = failure(op, error);
    }
  }
  // Each touched file is one transaction: read, apply its ops in order, write once.
  for (const [file, indexes] of indexesByFile) {
    const fileOps = indexes.map((index) => ops[index] as ValidOp);
    try {
      const text = await applyToFile(file, fileOps, results, indexes);
      if (text === null) continue;
      await mkdir(dirname(file), { recursive: true, mode: DIRECTORY_MODE });
      await writeAtomic(file, text, FILE_MODE);
    } catch (error) {
      if (!isFileSystemError(error)) throw error;
      const fileError = new MemoryStoreError("invalid_path", `${relative(store, file)}: ${error.message}`);
      for (const index of indexes) results[index] = failure(ops[index], fileError);
    }
  }
  return results;
}

/** Moves the memory_store `from` to `to` under the root. (move_memory_store) */
export async function moveMemoryStore(from: string, to: string, options: StoreOptions = {}): Promise<void> {
  const root = resolveRoot(options.root);
  await storeDir(root, from); // memory_store_missing before the root lock creates .locks
  await withRootLock(root, () => moveLocked(root, from, to));
}

async function moveLocked(root: string, from: string, to: string): Promise<void> {
  const source = await storeDir(root, from);
  const fromSegments = splitPath(from);
  const toSegments = splitPath(to);
  const isIntoItself = fromSegments.every((segment, position) => toSegments[position] === segment);
  if (isIntoItself) throw new MemoryStoreError("invalid_path", `cannot move ${from} into itself (${to})`);
  const target = await insideRoot(root, join(root, ...toSegments));
  if (await exists(target)) throw new MemoryStoreError("invalid_op", `${to} already exists`);
  try {
    await mkdir(dirname(target), { recursive: true, mode: DIRECTORY_MODE });
  } catch (error) {
    if (hasErrorCode(error, "EEXIST", "ENOTDIR")) {
      throw new MemoryStoreError("invalid_path", `${to} collides with an existing file`);
    }
    throw error;
  }
  await rename(source, target);
}
