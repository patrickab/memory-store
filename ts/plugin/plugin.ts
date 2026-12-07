/** Plugin seam: plugins declare logs and a renderer; the library opens the logs and renders a store's plugins to markdown. */
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Log, type Item, type RecordType, type schema } from "../log/index.ts";
import type { StoreOptions } from "../store/index.ts";
import { checkWritable, insideRoot, resolveRoot, splitPath, storeDir } from "../store/paths.ts";
import { ifMissing, MemoryStoreError, writeAtomic } from "../util.ts";

const LOG_DIRECTORY_MODE = 0o700;

/** One log of a plugin. */
export interface PluginLog {
  record: RecordType;
  /** Store path of the log, without extension: the log is `<memory_store>/<path>.jsonl`. */
  path: string;
  /** The log's schemas by name, exactly what `new Log(record, file, schemas)` takes; `{}` for none. */
  schemas: Record<string, ReturnType<typeof schema>>;
}

/** What a renderer sees of one log. */
export interface PluginLogState {
  /** The log's current items, in the order of `Log.state()`. */
  items: Item[];
  /** Ids of the items the plugin's `isStale` answered true for; empty when the plugin has no `isStale`. */
  staleIds: ReadonlySet<string>;
}

/** The memory_store being rendered, as the arguments of the store's read API. */
export interface PluginStore {
  memoryStore: string;
  /** The resolved root directory. */
  root: string;
}

/** A plugin: a plain object. No base class, no registration. */
export interface Plugin {
  /** Names the plugin in error messages; non-empty. */
  name: string;
  /** Its logs, keyed by a name the plugin chooses. */
  logs: Record<string, PluginLog>;
  /** Its markdown files from the state of its logs: target-relative path -> the file's whole text. It may read the store's memories and documents with `store`; it writes nothing. */
  render(logs: Record<string, PluginLogState>, store: PluginStore): Record<string, string> | Promise<Record<string, string>>;
  /** Optional staleness check: whether `item` of the log `logName` no longer holds. */
  isStale?(item: Item, logName: string): boolean | Promise<boolean>;
  /** Optional extra staleness: stale things that are no log items, e.g. facts of the store's memories. */
  stale?(store: PluginStore): StaleEntry[] | Promise<StaleEntry[]>;
}

/** A stale thing a plugin's `stale` reports. */
export interface StaleEntry {
  id: string;
  reason: string;
  item?: Item;
}

/** Target-relative paths, each list sorted; every rendered file is in exactly one list. */
export interface RenderedFiles {
  written: string[];
  unchanged: string[];
}

interface RenderedFile {
  path: string;
  text: string;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const isPlainObject = (value: unknown): boolean => isObject(value) && !Array.isArray(value);

function invalid(plugin: unknown, problem: string): MemoryStoreError {
  const name = isObject(plugin) && typeof plugin.name === "string" && plugin.name ? `plugin ${plugin.name}` : "plugin";
  return new MemoryStoreError("invalid", `${name}: ${problem}`);
}

/** Checks the shape of a declaration that may come from an untyped module export. */
function checkPlugin(plugin: unknown): asserts plugin is Plugin {
  if (!isObject(plugin)) throw invalid(plugin, "is no object");
  if (typeof plugin.name !== "string" || !plugin.name) throw invalid(plugin, "name must be a non-empty string");
  if (!isPlainObject(plugin.logs)) throw invalid(plugin, "logs must be a plain object");
  if (typeof plugin.render !== "function") throw invalid(plugin, "render must be a function");
  if (plugin.isStale !== undefined && typeof plugin.isStale !== "function") throw invalid(plugin, "isStale must be a function");
  if (plugin.stale !== undefined && typeof plugin.stale !== "function") throw invalid(plugin, "stale must be a function");
  for (const [key, log] of Object.entries(plugin.logs as Record<string, unknown>)) {
    const isLog = isObject(log) && isObject(log.record) && typeof log.path === "string" && isObject(log.schemas);
    if (!isLog) throw invalid(plugin, `log ${key} needs an object record, a string path and an object schemas`);
  }
}

/** The `.jsonl` file of a log inside the memory_store folder `store`. */
async function logFile(root: string, store: string, log: PluginLog): Promise<string> {
  const segments = splitPath(log.path);
  await checkWritable(store, segments);
  const last = segments[segments.length - 1]!;
  const file = join(store, ...segments.slice(0, -1), `${last}.jsonl`);
  return insideRoot(root, file);
}

async function logFiles(plugin: Plugin, memoryStore: string, options: StoreOptions): Promise<Record<string, string>> {
  const root = resolveRoot(options.root);
  const store = await storeDir(root, memoryStore);
  const files: Record<string, string> = {};
  for (const [key, log] of Object.entries(plugin.logs)) files[key] = await logFile(root, store, log);
  return files;
}

/** The plugin's logs in a memory_store, by the keys of `plugin.logs`, ready to append to. */
export async function pluginLogs(plugin: Plugin, memoryStore: string, options: StoreOptions = {}): Promise<Record<string, Log>> {
  checkPlugin(plugin);
  const files = await logFiles(plugin, memoryStore, options);
  const logs: Record<string, Log> = {};
  for (const [key, file] of Object.entries(files)) {
    await mkdir(dirname(file), { recursive: true, mode: LOG_DIRECTORY_MODE });
    const { record, schemas } = plugin.logs[key]!;
    logs[key] = new Log(record, file, schemas);
  }
  return logs;
}

/** Renders every plugin's files of one memory_store into `targetDir`, writing only the files whose content changed. */
export async function renderMemoryStore(
  memoryStore: string,
  targetDir: string,
  plugins: readonly Plugin[],
  options: StoreOptions = {},
): Promise<RenderedFiles> {
  const store: PluginStore = { memoryStore, root: resolveRoot(options.root) };
  const files: RenderedFile[] = [];
  for (const plugin of plugins) files.push(...(await renderPlugin(plugin, store, options)));
  checkRenderedFiles(files);
  return writeChangedFiles(targetDir, files);
}

async function renderPlugin(plugin: Plugin, store: PluginStore, options: StoreOptions): Promise<RenderedFile[]> {
  checkPlugin(plugin);
  const states = await logStates(plugin, store.memoryStore, options);
  const rendered: Record<string, unknown> = await plugin.render(states, store);
  return Object.entries(rendered).map(([path, text]) => {
    if (typeof text !== "string") throw invalid(plugin, `text of ${path} is no string`);
    return { path, text };
  });
}

/** The staleness pass: per log key its items and stale ids; creates no directory. */
async function logStates(plugin: Plugin, memoryStore: string, options: StoreOptions): Promise<Record<string, PluginLogState>> {
  const files = await logFiles(plugin, memoryStore, options);
  const states: Record<string, PluginLogState> = {};
  for (const [key, file] of Object.entries(files)) {
    const { record, schemas } = plugin.logs[key]!;
    const items = await new Log(record, file, schemas).state();
    states[key] = { items, staleIds: await staleIds(plugin, key, items) };
  }
  return states;
}

/** One stale item: the plugin's `name`, the log's key in `plugin.logs`, the item. */
export interface StaleItem {
  plugin: string;
  log: string;
  item: Item;
}

/** One entry of a plugin's `stale`, with the plugin's `name`. */
export interface PluginStaleEntry extends StaleEntry {
  plugin: string;
}

/**
 * The items the plugins' `isStale` answers true for, in the order of plugins, log keys, items,
 * each plugin's `stale` entries after its items. Renders and writes nothing.
 */
export async function staleItems(
  memoryStore: string,
  plugins: readonly Plugin[],
  options: StoreOptions = {},
): Promise<(StaleItem | PluginStaleEntry)[]> {
  for (const plugin of plugins) checkPlugin(plugin);
  const store: PluginStore = { memoryStore, root: resolveRoot(options.root) };
  const stale: (StaleItem | PluginStaleEntry)[] = [];
  for (const plugin of plugins) {
    const states = await logStates(plugin, memoryStore, options);
    for (const [log, { items, staleIds }] of Object.entries(states)) {
      for (const item of items) if (staleIds.has(item.id)) stale.push({ plugin: plugin.name, log, item });
    }
    const extraEntries = plugin.stale ? await plugin.stale(store) : [];
    stale.push(...extraEntries.map((entry) => ({ plugin: plugin.name, ...entry })));
  }
  return stale;
}

async function staleIds(plugin: Plugin, logName: string, items: Item[]): Promise<Set<string>> {
  const stale = new Set<string>();
  if (!plugin.isStale) return stale;
  for (const item of items) {
    if (await plugin.isStale(item, logName)) stale.add(item.id);
  }
  return stale;
}

function checkRenderedFiles(files: readonly RenderedFile[]): void {
  const seen = new Set<string>();
  for (const { path } of files) {
    splitPath(path);
    if (!path.endsWith(".md")) throw new MemoryStoreError("invalid_path", `rendered file ${path} is no .md file`);
    if (seen.has(path)) throw new MemoryStoreError("invalid", `${path} is rendered twice`);
    seen.add(path);
  }
}

async function writeChangedFiles(targetDir: string, files: readonly RenderedFile[]): Promise<RenderedFiles> {
  const result: RenderedFiles = { written: [], unchanged: [] };
  for (const { path, text } of files) {
    const file = join(targetDir, path);
    const current = await ifMissing(readFile(file, "utf8"), null);
    if (current === text) {
      result.unchanged.push(path);
      continue;
    }
    await writeAtomic(file, text);
    result.written.push(path);
  }
  result.written.sort();
  result.unchanged.sort();
  return result;
}
