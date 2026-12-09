/** Listing and reading of memory_stores; takes no lock and writes nothing. */
import { readdir, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { MemoryStoreError } from "../util.ts";
import { activeFacts, loadMemory, readStrictUtf8, timestamp, type MemoryFact, type MemoryFile } from "./memory.ts";
import {
  checkDeclared,
  insideRoot,
  isBrainstorm,
  isDirectory,
  isDocument,
  isFile,
  isMemoryStore,
  readDirectories,
  resolveRoot,
  splitPath,
  storeDir,
  targetFile,
  type StoreOptions,
} from "./paths.ts";

export interface Memory { description: string; facts: MemoryFact[] }
export interface MemoryEntry { path: string; description: string; facts: number; updated: string | null; error?: "corrupt" }
export interface DocumentEntry { path: string; bytes: number; modified: string }
export interface LogEntry { path: string; bytes: number; modified: string }
export interface MemoryListing {
  memoryStores: string[];
  directories: string[];
  memories: MemoryEntry[];
  documents: DocumentEntry[];
  brainstorms: string[];
  logs: LogEntry[];
}

const MISSING_FILE_CODES = new Set(["ENOENT", "EISDIR", "ENOTDIR"]);

function isMissingFileError(error: unknown): boolean {
  return MISSING_FILE_CODES.has((error as NodeJS.ErrnoException)?.code ?? "");
}

function posixRelative(base: string, path: string): string {
  return relative(base, path).split("\\").join("/");
}

async function sortedChildren(folder: string): Promise<string[]> {
  const names = await readdir(folder);
  return names.sort().map((name) => join(folder, name));
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** Memory_stores below `folder`, depth-first, not descending into memory_stores. */
async function findMemoryStores(root: string, folder: string, skip: readonly string[] = []): Promise<string[]> {
  const found: string[] = [];
  for (const child of await sortedChildren(folder)) {
    const name = baseName(child);
    if (!(await isDirectory(child)) || name.startsWith(".") || skip.includes(name)) continue;
    if (await isMemoryStore(child)) found.push(posixRelative(root, child));
    else found.push(...(await findMemoryStores(root, child)));
  }
  return found;
}

async function memoryEntry(store: string, file: string): Promise<MemoryEntry> {
  const path = posixRelative(store, file).slice(0, -".json".length);
  let memory: MemoryFile;
  try {
    memory = (await loadMemory(file)) ?? { facts: [] };
  } catch (error) {
    if (!(error instanceof MemoryStoreError)) throw error;
    return { path, description: "", facts: 0, updated: null, error: "corrupt" };
  }
  const active = activeFacts(memory);
  let latest = "";
  for (const fact of active) {
    const updated = fact.updated || "";
    if (updated > latest) latest = updated;
  }
  return { path, description: memory.description ?? "", facts: active.length, updated: latest || null };
}

async function fileEntry(store: string, file: string): Promise<DocumentEntry | LogEntry> {
  const stats = await stat(file);
  return { path: posixRelative(store, file), bytes: stats.size, modified: timestamp(stats.mtime) };
}

/** Those of `memoryStores` (root-relative) whose marker holds the brainstorm mark, in their order. */
async function brainstormsOf(root: string, memoryStores: readonly string[]): Promise<string[]> {
  const brainstorms: string[] = [];
  for (const memoryStore of memoryStores) {
    if (await isBrainstorm(join(root, memoryStore))) brainstorms.push(memoryStore);
  }
  return brainstorms;
}

function emptyListing(): MemoryListing {
  return { memoryStores: [], directories: [], memories: [], documents: [], brainstorms: [], logs: [] };
}

export async function listMemories(memoryStore = "", path = "", options: StoreOptions = {}): Promise<MemoryListing> {
  const root = resolveRoot(options.root);
  const listing = emptyListing();
  if (!memoryStore) {
    if (path) throw new MemoryStoreError("invalid_path", "path needs a memory_store");
    if (await isDirectory(root)) listing.memoryStores = await findMemoryStores(root, root);
    listing.brainstorms = await brainstormsOf(root, listing.memoryStores);
    return listing;
  }
  const store = await storeDir(root, memoryStore);
  const declared = await readDirectories(store);
  let folder = store;
  if (!path) {
    listing.memoryStores = await findMemoryStores(root, store, declared);
    listing.directories = [...declared].sort();
  } else {
    const segments = splitPath(path);
    if (!declared.includes(segments[0]!)) {
      throw new MemoryStoreError("undeclared_directory", `${segments[0]} is not a declared directory`);
    }
    folder = await insideRoot(root, join(store, ...segments));
    if (!(await isDirectory(folder))) {
      if (segments.length === 1) return listing;
      throw new MemoryStoreError("not_found", `no directory ${path}`);
    }
    for (const child of await sortedChildren(folder)) {
      if (!(await isDirectory(child)) || baseName(child).startsWith(".")) continue;
      if (await isMemoryStore(child)) listing.memoryStores.push(posixRelative(root, child));
      else listing.directories.push(posixRelative(store, child));
    }
  }
  listing.brainstorms = await brainstormsOf(root, listing.memoryStores);
  for (const child of await sortedChildren(folder)) {
    if (!(await isFile(child)) || baseName(child).startsWith(".")) continue;
    if (child.endsWith(".json")) listing.memories.push(await memoryEntry(store, child));
    else if (child.endsWith(".md")) listing.documents.push(await fileEntry(store, child));
    else if (child.endsWith(".jsonl")) listing.logs.push(await fileEntry(store, child));
  }
  return listing;
}

export function renderList(listing: MemoryListing): string {
  const lines: string[] = [];
  if (listing.memoryStores.length) lines.push("memory_stores: " + listing.memoryStores.join(", "));
  if (listing.brainstorms.length) lines.push("brainstorms: " + listing.brainstorms.join(", "));
  if (listing.directories.length) lines.push("directories: " + listing.directories.join(", "));
  if (listing.memories.length) {
    lines.push("memories:");
    for (const memory of listing.memories) {
      if (memory.error) {
        lines.push(`- ${memory.path} — ${memory.error}`);
        continue;
      }
      const description = memory.description ? ` — ${memory.description}` : "";
      lines.push(`- ${memory.path}${description} · ${memory.facts} facts · updated ${memory.updated || "-"}`);
    }
  }
  if (listing.documents.length) {
    lines.push("documents:");
    for (const document of listing.documents) {
      lines.push(`- ${document.path} · ${document.bytes} bytes · modified ${document.modified}`);
    }
  }
  if (listing.logs.length) {
    lines.push("logs:");
    for (const log of listing.logs) lines.push(`- ${log.path} · ${log.bytes} bytes · modified ${log.modified}`);
  }
  return lines.length ? lines.join("\n") + "\n" : "(empty)\n";
}

async function readExistingMemory(root: string, store: string, path: unknown): Promise<MemoryFile> {
  const segments = splitPath(path);
  if (isDocument(path as string)) {
    throw new MemoryStoreError("invalid_path", `${path} is a document, not a memory`);
  }
  const memory = await loadMemory(await insideRoot(root, targetFile(store, segments)));
  if (memory === null) throw new MemoryStoreError("not_found", `no memory ${path}`);
  return memory;
}

export async function readMemory(memoryStore: string, path: string, options: StoreOptions = {}): Promise<Memory> {
  const root = resolveRoot(options.root);
  const store = await storeDir(root, memoryStore);
  await checkDeclared(store, splitPath(path));
  const memory = await readExistingMemory(root, store, path);
  return { description: memory.description ?? "", facts: activeFacts(memory) };
}

async function readExistingDocument(root: string, store: string, path: string): Promise<string> {
  const file = await insideRoot(root, targetFile(store, splitPath(path)));
  try {
    return await readStrictUtf8(file);
  } catch (error) {
    if (isMissingFileError(error)) throw new MemoryStoreError("not_found", `no document ${path}`);
    throw error;
  }
}

export async function readDocument(memoryStore: string, path: string, options: StoreOptions = {}): Promise<string> {
  const root = resolveRoot(options.root);
  const store = await storeDir(root, memoryStore);
  const segments = splitPath(path);
  if (!isDocument(path)) throw new MemoryStoreError("invalid_path", `${path} is a memory, not a document`);
  await checkDeclared(store, segments);
  return readExistingDocument(root, store, path);
}

function renderMemory(path: string, memory: MemoryFile, withIds: boolean): string {
  const heading = memory.description ? `## ${path} — ${memory.description}` : `## ${path}`;
  const facts = activeFacts(memory);
  const lines = facts.map((fact) => (withIds ? `- [${fact.id}] ${fact.text}` : `- ${fact.text}`));
  return [heading, ...(lines.length ? lines : ["(no facts)"])].join("\n");
}

async function readSection(root: string, store: string, path: string, withIds: boolean): Promise<string> {
  try {
    if (typeof path === "string" && isDocument(path)) {
      const text = await readExistingDocument(root, store, path);
      return `## ${path}\n${text}`.replace(/\n+$/, "");
    }
    return renderMemory(path, await readExistingMemory(root, store, path), withIds);
  } catch (error) {
    if (!(error instanceof MemoryStoreError)) throw error;
    return `## ${path} — ${error.code}: ${error.message}`;
  }
}

export async function readMemories(
  memoryStore: string,
  paths: readonly string[],
  options: StoreOptions & { ids?: boolean } = {},
): Promise<string> {
  const root = resolveRoot(options.root);
  const store = await storeDir(root, memoryStore);
  const sections: string[] = [];
  for (const path of paths) sections.push(await readSection(root, store, path, options.ids ?? true));
  return sections.length ? sections.join("\n\n") + "\n" : "";
}
