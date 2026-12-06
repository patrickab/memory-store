import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Log, line, record, type Item } from "../log/index.ts";
import { applyMemoryOps, createMemoryStore, readMemories, readMemory } from "../store/index.ts";
import { MemoryStoreError } from "../util.ts";
import { pluginLogs, renderMemoryStore, type Plugin, type PluginLogState } from "./index.ts";

const note = record("note", { describe: "a note", fields: { title: line() } });

let directory: string;
let root: string;
let target: string;
let options: { root: string };
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "plugin-test-"));
  root = join(directory, "root");
  target = join(directory, "target");
  options = { root };
  await createMemoryStore("demo", ["run"], options);
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function titles(state: PluginLogState): string {
  return state.items.map((item) => `- ${item.title}\n`).join("");
}

function notesPlugin(path = "run/notes", overrides: Partial<Plugin> = {}): Plugin {
  return {
    name: "notes",
    logs: { notes: { record: note, path, schemas: {} } },
    render: (logs) => ({ "NOTES.md": titles(logs.notes!) }),
    ...overrides,
  };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(() => null, (caught: unknown) => caught);
}

async function errorCode(promise: Promise<unknown>): Promise<string> {
  const error = await rejection(promise);
  expect(error).toBeInstanceOf(MemoryStoreError);
  return (error as MemoryStoreError).code;
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false);
}

const inode = async (path: string): Promise<number> => (await stat(path)).ino;

test("pluginLogs opens each log in the store and creates missing directories", async () => {
  const plugin: Plugin = {
    name: "two",
    logs: {
      notes: { record: note, path: "run/notes", schemas: {} },
      deep: { record: note, path: "run/sub/deep", schemas: {} },
    },
    render: () => ({}),
  };
  const logs = await pluginLogs(plugin, "demo", options);
  expect(Object.keys(logs).sort()).toEqual(["deep", "notes"]);
  const added = await logs.notes!.add({ title: "first" }, "tester");

  const file = join(root, "demo", "run", "notes.jsonl");
  expect(await readFile(file, "utf8")).toContain(added.id);
  expect((await stat(join(root, "demo", "run", "sub"))).mode & 0o777).toBe(0o700);
  const items = await new Log(note, file, {}).state();
  expect(items.map((item) => [item.id, item.title])).toEqual([[added.id, "first"]]);
});

test("pluginLogs and renderMemoryStore reject invalid stores, paths and declarations", async () => {
  const outside = join(directory, "outside");
  await mkdir(outside);
  await symlink(outside, join(root, "demo", "run", "link"));
  const validLog = { record: note, path: "run/notes", schemas: {} };
  const render = () => ({});
  const rows: [string, unknown, string][] = [
    ["missing", notesPlugin(), "memory_store_missing"],
    ["demo", notesPlugin("other/notes"), "undeclared_directory"],
    ["demo", notesPlugin("../notes"), "invalid_path"],
    ["demo", notesPlugin("/abs"), "invalid_path"],
    ["demo", notesPlugin(".hidden"), "invalid_path"],
    ["demo", notesPlugin(""), "invalid_path"],
    ["demo", notesPlugin("run/link/notes"), "invalid_path"],
    ["demo", null, "invalid"],
    ["demo", "plugin", "invalid"],
    ["demo", { logs: {}, render }, "invalid"],
    ["demo", { name: "", logs: {}, render }, "invalid"],
    ["demo", { name: "p", logs: [], render }, "invalid"],
    ["demo", { name: "p", logs: {} }, "invalid"],
    ["demo", { name: "p", logs: {}, render, isStale: "no" }, "invalid"],
    ["demo", { name: "p", logs: { notes: { path: "run/notes", schemas: {} } }, render }, "invalid"],
    ["demo", { name: "p", logs: { notes: { ...validLog, path: 3 } }, render }, "invalid"],
  ];
  for (const [memoryStore, plugin, code] of rows) {
    expect(await errorCode(pluginLogs(plugin as Plugin, memoryStore, options))).toBe(code);
    expect(await errorCode(renderMemoryStore(memoryStore, target, [plugin as Plugin], options))).toBe(code);
    expect(await exists(target)).toBe(false);
  }
});

test("renderMemoryStore writes only changed files", async () => {
  const first = notesPlugin();
  const second: Plugin = {
    name: "docs",
    logs: {},
    render: () => ({ "docs/b.md": "b\n", "docs/a.md": "a\n" }),
  };
  const logs = await pluginLogs(first, "demo", options);
  await logs.notes!.add({ title: "one" }, "tester");
  const file = (path: string) => join(target, path);

  expect(await renderMemoryStore("demo", target, [first, second], options)).toEqual({
    written: ["NOTES.md", "docs/a.md", "docs/b.md"],
    unchanged: [],
  });
  expect(await readFile(file("NOTES.md"), "utf8")).toBe("- one\n");
  expect(await readFile(file("docs/a.md"), "utf8")).toBe("a\n");
  expect(await readFile(file("docs/b.md"), "utf8")).toBe("b\n");
  const inodes = [await inode(file("NOTES.md")), await inode(file("docs/a.md")), await inode(file("docs/b.md"))];

  expect(await renderMemoryStore("demo", target, [first, second], options)).toEqual({
    written: [],
    unchanged: ["NOTES.md", "docs/a.md", "docs/b.md"],
  });
  expect([await inode(file("NOTES.md")), await inode(file("docs/a.md")), await inode(file("docs/b.md"))]).toEqual(inodes);

  await logs.notes!.add({ title: "two" }, "tester");
  expect(await renderMemoryStore("demo", target, [first, second], options)).toEqual({
    written: ["NOTES.md"],
    unchanged: ["docs/a.md", "docs/b.md"],
  });
  expect(await readFile(file("NOTES.md"), "utf8")).toBe("- one\n- two\n");
  expect([await inode(file("docs/a.md")), await inode(file("docs/b.md"))]).toEqual(inodes.slice(1));
});

test("renderMemoryStore hands the renderer items and stale ids", async () => {
  const logs = await pluginLogs(notesPlugin(), "demo", options);
  const added: Item[] = [];
  for (const title of ["a", "b", "c"]) added.push(await logs.notes!.add({ title }, "tester"));

  const calls: [string, string][] = [];
  const handed: Record<string, PluginLogState>[] = [];
  const capture = (states: Record<string, PluginLogState>) => {
    handed.push(states);
    return {};
  };
  const isStale = async (item: Item, logName: string) => {
    calls.push([item.id, logName]);
    return item.id === added[1]!.id;
  };
  await renderMemoryStore("demo", target, [notesPlugin("run/notes", { render: capture, isStale })], options);
  await renderMemoryStore("demo", target, [notesPlugin("run/notes", { render: capture })], options);

  const ids = added.map((item) => item.id);
  expect(handed[0]!.notes!.items.map((item) => item.id)).toEqual(ids);
  expect([...handed[0]!.notes!.staleIds]).toEqual([ids[1]!]);
  expect(calls).toEqual(ids.map((id) => [id, "notes"]));
  expect(handed[1]!.notes!.staleIds.size).toBe(0);
});

test("renderMemoryStore writes nothing when a render fails", async () => {
  const failure = new Error("boom");
  const renderOnly = (files: Record<string, unknown>): Plugin =>
    ({ name: "other", logs: {}, render: () => files }) as Plugin;
  const rows: [Plugin, string | Error][] = [
    [renderOnly({ "NOTES.md": "x" }), "invalid"],
    [renderOnly({ "../x.md": "x" }), "invalid_path"],
    [renderOnly({ "/abs.md": "x" }), "invalid_path"],
    [renderOnly({ "notes.txt": "x" }), "invalid_path"],
    [renderOnly({ ".hidden.md": "x" }), "invalid_path"],
    [renderOnly({ "a//b.md": "x" }), "invalid_path"],
    [renderOnly({ "x.md": 3 }), "invalid"],
    [{ name: "other", logs: {}, render: () => { throw failure; } }, failure],
    [notesPlugin("run/notes", { name: "other", render: () => ({}), isStale: () => { throw failure; } }), failure],
  ];
  const logs = await pluginLogs(notesPlugin(), "demo", options);
  await logs.notes!.add({ title: "one" }, "tester");
  for (const [second, expected] of rows) {
    const result = renderMemoryStore("demo", target, [notesPlugin(), second], options);
    if (expected instanceof Error) expect(await rejection(result)).toBe(expected);
    else expect(await errorCode(result)).toBe(expected);
    expect(await exists(target)).toBe(false);
  }
});

test("renderMemoryStore renders a never-written log without creating its directory", async () => {
  const result = await renderMemoryStore("demo", target, [notesPlugin("run/sub/deep")], options);
  expect(result.written).toEqual(["NOTES.md"]);
  expect(await readFile(join(target, "NOTES.md"), "utf8")).toBe("");
  expect(await exists(join(root, "demo", "run", "sub"))).toBe(false);
});

test("an async renderer reads the store's memory and document through its store argument", async () => {
  await applyMemoryOps("demo", [
    { op: "add", path: "facts", text: "the fact text", description: "facts" },
    { op: "write_doc", path: "notes.md", text: "the document text" },
  ], options);
  let received: unknown;
  const plugin = notesPlugin("run/notes", {
    render: async (_logs, store) => {
      received = store;
      const memory = await readMemory(store.memoryStore, "facts", { root: store.root });
      const document = await readMemories(store.memoryStore, ["notes.md"], { root: store.root });
      return { "OUT.md": `${JSON.stringify(memory)}\n${JSON.stringify(document)}` };
    },
  });

  await renderMemoryStore("demo", target, [plugin], options);

  expect(received).toEqual({ memoryStore: "demo", root });
  const text = await readFile(join(target, "OUT.md"), "utf8");
  expect(text).toContain("the fact text");
  expect(text).toContain("the document text");
});

test("a rejecting renderer leaves the target directory uncreated", async () => {
  const failure = new Error("render failed");
  const failing = notesPlugin("run/notes", { name: "failing", render: () => Promise.reject(failure) });

  expect(await rejection(renderMemoryStore("demo", target, [notesPlugin(), failing], options))).toBe(failure);
  expect(stat(target)).rejects.toThrow();
});
