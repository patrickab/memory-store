import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStoreError } from "../util.ts";
import * as store from "./index.ts";
import {
  applyMemoryOps,
  createMemoryStore,
  listMemories,
  type MemoryListing,
  type MemoryOpResult,
  readDocument,
  readMemories,
  readMemory,
  renderList,
} from "./index.ts";

let directory: string;
let root: string;
let options: { root: string };
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "store-read-test-"));
  root = join(directory, "root");
  options = { root };
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

async function errorCode(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(() => null, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(MemoryStoreError);
  return (error as MemoryStoreError).code;
}

async function add(memoryStore: string, path: string, text: string, description = "d"): Promise<string> {
  const [result] = await applyMemoryOps(memoryStore, [{ op: "add", path, text, description }], options);
  return okId(result!);
}

function okId(result: MemoryOpResult): string {
  if (!result.ok) throw new Error(`op failed: ${result.error}`);
  return result.id!;
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false);
}

test("readMemories renders ids, no ids and failures; readMemory throws", async () => {
  await createMemoryStore("p", ["map"], options);
  const first = await add("p", "map/auth", "first", "Auth decisions");
  const second = await add("p", "map/auth", "second", "Auth decisions");
  expect(await readMemories("p", ["map/auth"], options)).toBe(
    `## map/auth — Auth decisions\n- [${second}] second\n- [${first}] first\n`,
  );
  expect(await readMemories("p", ["map/auth"], { ...options, ids: false })).toBe(
    "## map/auth — Auth decisions\n- second\n- first\n",
  );
  const failures = await readMemories("p", ["map/nope", "../x"], options);
  const [nope, outside] = failures.split("\n\n");
  expect(nope!.startsWith("## map/nope — not_found")).toBe(true);
  expect(outside!.startsWith("## ../x — invalid_path")).toBe(true);
  expect(await errorCode(readMemory("p", "map/nope", options))).toBe("not_found");
  expect(await errorCode(readMemory("p", "a.md", options))).toBe("invalid_path");
});

test("readMemories of foreign memories, documents and missing paths", async () => {
  await createMemoryStore("p", ["run"], options);
  const retiredFact = { id: "abc", text: "t", retired: "2026-01-01T00:00:00Z" };
  await writeFile(join(root, "p/run/old.json"), JSON.stringify({ facts: [retiredFact] }));
  await applyMemoryOps("p", [{ op: "write_doc", path: "run/c.md", text: "# v1\n\n\n" }], options);
  await writeFile(join(root, "p/run/bad.md"), new Uint8Array([0x61, 0xff]));
  await mkdir(join(root, "p/run/dir.md"));
  const read = (path: string) => readMemories("p", [path], options);
  expect(await read("run/old")).toBe("## run/old\n(no facts)\n");
  expect(await read("run/c.md")).toBe("## run/c.md\n# v1\n");
  expect((await read("run/bad.md")).startsWith("## run/bad.md — corrupt: ")).toBe(true);
  expect((await read("run/dir.md")).startsWith("## run/dir.md — not_found")).toBe(true);
  expect((await read("run/missing.md")).startsWith("## run/missing.md — not_found")).toBe(true);
  expect(await readMemories("p", [], options)).toBe("");
  expect(await errorCode(readMemories("missing", [], options))).toBe("memory_store_missing");
});

test("reads after update, retire, describe and a multi-fact add", async () => {
  await createMemoryStore("p", [], options);
  const jwt = await add("p", "m", "JWT");
  const [updated] = await applyMemoryOps("p", [{ op: "update", path: "m", id: jwt, text: "sessions" }], options);
  const sessions = okId(updated!);
  await add("p", "r", "keep");
  const gone = await add("p", "r", "gone");
  await applyMemoryOps("p", [{ op: "retire", path: "r", id: gone }], options);
  await add("p", "d", "x", "first");
  await add("p", "d", "y", "second");
  await applyMemoryOps("p", [
    { op: "add", path: "a", text: "one", description: "d" },
    { op: "add", path: "a", text: "two" },
  ], options);

  expect((await readMemory("p", "m", options)).facts.map((fact) => fact.text)).toEqual(["sessions"]);
  const renderedM = await readMemories("p", ["m"], options);
  expect(renderedM).toContain(`- [${sessions}] sessions`);
  expect(renderedM).not.toContain("JWT");
  expect((await readMemory("p", "r", options)).facts.map((fact) => fact.text)).toEqual(["keep"]);
  expect(await readMemories("p", ["r"], options)).not.toContain("gone");
  const entryR = (await listMemories("p", "", options)).memories.find((entry) => entry.path === "r");
  expect(entryR!.facts).toBe(1);
  expect((await readMemory("p", "d", options)).description).toBe("second");
  expect((await readMemory("p", "a", options)).facts.map((fact) => fact.text)).toEqual(["two", "one"]);
});

test("listMemories of root, store and directories", async () => {
  const empty = { memoryStores: [], directories: [], memories: [], documents: [], brainstorms: [], logs: [] };
  expect(await listMemories("", "", options)).toEqual(empty);
  expect(await exists(root)).toBe(false);
  await createMemoryStore("user", [], options);
  await createMemoryStore("proj", ["map", "run"], options);
  await createMemoryStore("proj/run1", [], options);
  await createMemoryStore("group/inner", [], options);
  await add("proj", "decisions", "fact", "Decisions");
  await add("proj", "map/auth", "fact");
  await applyMemoryOps("proj", [{ op: "write_doc", path: "run/c.md", text: "abc" }], options);

  expect((await listMemories("", "", options)).memoryStores).toEqual(["group/inner", "proj", "user"]);
  const proj = await listMemories("proj", "", options);
  expect(proj.memoryStores).toEqual(["proj/run1"]);
  expect(proj.directories).toEqual(["map", "run"]);
  expect(proj.documents).toEqual([]);
  expect(proj.memories).toHaveLength(1);
  const decisions = proj.memories[0]!;
  expect([decisions.path, decisions.description, decisions.facts]).toEqual(["decisions", "Decisions", 1]);
  expect(decisions.updated!.endsWith("Z")).toBe(true);
  expect((await listMemories("proj", "map", options)).memories.map((entry) => entry.path)).toEqual(["map/auth"]);
  const run = await listMemories("proj", "run", options);
  expect(run.documents).toHaveLength(1);
  expect([run.documents[0]!.path, run.documents[0]!.bytes]).toEqual(["run/c.md", 3]);
  expect(run.documents[0]!.modified).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  expect(await errorCode(listMemories("proj", "nope", options))).toBe("undeclared_directory");
  expect(await errorCode(listMemories("missing", "", options))).toBe("memory_store_missing");
  expect(await errorCode(listMemories("", "map", options))).toBe("invalid_path");
  const rendered = renderList(proj);
  expect(rendered).toContain("memory_stores: proj/run1");
  expect(rendered).toContain("- decisions — Decisions · 1 facts");
  expect(renderList(await listMemories("user", "", options))).toBe("(empty)\n");
});

test("renderList renders every section", () => {
  const listing: MemoryListing = {
    memoryStores: ["p/a", "p/b"],
    directories: ["map", "run"],
    memories: [
      { path: "m", description: "D", facts: 2, updated: "2026-01-02T03:04:05Z" },
      { path: "n", description: "", facts: 0, updated: null },
      { path: "bad", description: "", facts: 0, updated: null, error: "corrupt" },
    ],
    documents: [{ path: "run/c.md", bytes: 3, modified: "2026-01-02T03:04:05Z" }],
    brainstorms: [],
    logs: [],
  };
  expect(renderList(listing)).toBe([
    "memory_stores: p/a, p/b",
    "directories: map, run",
    "memories:",
    "- m — D · 2 facts · updated 2026-01-02T03:04:05Z",
    "- n · 0 facts · updated -",
    "- bad — corrupt",
    "documents:",
    "- run/c.md · 3 bytes · modified 2026-01-02T03:04:05Z",
    "",
  ].join("\n"));
});

test("listMemories lists the logs of the listed folder", async () => {
  await createMemoryStore("p", ["run"], options);
  await mkdir(join(root, "p/run"), { recursive: true });
  await writeFile(join(root, "p/top.jsonl"), "{}\n");
  for (const name of ["b.jsonl", "a.jsonl", "a.lock", "a.fold", ".hidden.jsonl"]) {
    await writeFile(join(root, "p/run", name), "x");
  }
  await writeFile(join(root, "root.jsonl"), "x");

  const top = await listMemories("p", "", options);
  expect(top.logs.map((log) => [log.path, log.bytes])).toEqual([["top.jsonl", 3]]);
  expect(top.logs[0]!.modified).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  const run = await listMemories("p", "run", options);
  expect(run.logs.map((log) => log.path)).toEqual(["run/a.jsonl", "run/b.jsonl"]);
  expect([run.memories, run.documents, run.brainstorms]).toEqual([[], [], []]);
  expect((await listMemories("", "", options)).logs).toEqual([]);
});

test("renderList prints logs after documents and (empty) only without logs", () => {
  const empty: MemoryListing = {
    memoryStores: [], directories: [], memories: [], documents: [], brainstorms: [], logs: [],
  };
  const document = { path: "run/c.md", bytes: 3, modified: "2026-01-02T03:04:05Z" };
  const log = { path: "run/plan.jsonl", bytes: 7, modified: "2026-01-02T03:04:06Z" };
  const logLines = ["logs:", "- run/plan.jsonl · 7 bytes · modified 2026-01-02T03:04:06Z", ""];
  expect(renderList(empty)).toBe("(empty)\n");
  expect(renderList({ ...empty, logs: [log] })).toBe(logLines.join("\n"));
  expect(renderList({ ...empty, documents: [document], logs: [log] })).toBe([
    "documents:",
    "- run/c.md · 3 bytes · modified 2026-01-02T03:04:05Z",
    ...logLines,
  ].join("\n"));
});

test("listMemories names the marked stores in brainstorms; a corrupt marker stays listed and unmarked", async () => {
  await createMemoryStore("proj", ["run"], options);
  await createMemoryStore("proj/b-review", [], { ...options, brainstorm: true });
  await createMemoryStore("proj/a-plain", [], options);
  await createMemoryStore("proj/run/z-review", [], { ...options, brainstorm: true });
  await createMemoryStore("proj/run/inner", [], options);
  await createMemoryStore("user", [], { ...options, brainstorm: true });
  await createMemoryStore("broken", [], options);
  await writeFile(join(root, "broken/.memory_store"), "{ not json");

  const rootListing = await listMemories("", "", options);
  expect(rootListing.memoryStores).toEqual(["broken", "proj", "user"]);
  expect(rootListing.brainstorms).toEqual(["user"]);
  const top = await listMemories("proj", "", options);
  expect([top.memoryStores, top.brainstorms]).toEqual([["proj/a-plain", "proj/b-review"], ["proj/b-review"]]);
  const run = await listMemories("proj", "run", options);
  expect([run.memoryStores, run.brainstorms]).toEqual([["proj/run/inner", "proj/run/z-review"], ["proj/run/z-review"]]);
});

test("renderList prints brainstorms after memory_stores, which stays unchanged", () => {
  const listing: MemoryListing = {
    memoryStores: ["p/a", "p/b"], directories: ["map"], memories: [], documents: [], brainstorms: ["p/b"], logs: [],
  };
  expect(renderList(listing)).toBe("memory_stores: p/a, p/b\nbrainstorms: p/b\ndirectories: map\n");
});

test("listMemories order and kinds", async () => {
  await createMemoryStore("a/x", [], options);
  await createMemoryStore("a-b", [], options);
  await createMemoryStore("B", ["map"], options);
  await add("B", "a", "fact");
  await add("B", "a-b", "fact");
  await writeFile(join(root, "B/.hidden.json"), JSON.stringify({ facts: [] }));
  await writeFile(join(root, "B/notes.txt"), "x");
  await add("a-b", "target", "fact");
  await symlink(join(root, "a-b/target.json"), join(root, "B/link.json"));
  await mkdir(join(root, "B/map/sub"));
  await mkdir(join(root, "B/map/.dot"));
  await createMemoryStore("B/map/inner", [], options);
  await writeFile(join(root, "B/.memory_store"), JSON.stringify({ directories: ["gone", "map"] }));

  expect((await listMemories("", "", options)).memoryStores).toEqual(["B", "a/x", "a-b"]);
  expect((await listMemories("B", "", options)).memories.map((entry) => entry.path)).toEqual(["a-b", "a", "link"]);
  const map = await listMemories("B", "map", options);
  expect(map.memoryStores).toEqual(["B/map/inner"]);
  expect(map.directories).toEqual(["map/sub"]);
  expect(await listMemories("B", "gone", options)).toEqual({
    memoryStores: [], directories: [], memories: [], documents: [], brainstorms: [], logs: [],
  });
  expect(await errorCode(listMemories("B", "map/none", options))).toBe("not_found");
});

test("corrupt memories in readMemory, readMemories and listMemories", async () => {
  await createMemoryStore("p", [], options);
  await add("p", "good", "fact");
  const fact = { id: "abc", text: "t", created: null, updated: null, retired: null, superseded_by: null };
  await writeFile(join(root, "p/dup.json"), JSON.stringify({ description: "d", facts: [fact, fact] }));
  await writeFile(join(root, "p/bad.json"), "{not json");
  await writeFile(join(root, "p/bytes.json"), new Uint8Array([0xff]));
  await writeFile(join(root, "p/stamp.json"), JSON.stringify({ description: "d", facts: [{ ...fact, updated: 5 }] }));
  for (const path of ["dup", "bad", "bytes", "stamp"]) {
    expect(await errorCode(readMemory("p", path, options))).toBe("corrupt");
    expect((await readMemories("p", [path], options)).startsWith(`## ${path} — corrupt`)).toBe(true);
  }
  const memories = (await listMemories("p", "", options)).memories;
  const errors = Object.fromEntries(memories.map((entry) => [entry.path, entry.error ?? "none"]));
  expect(errors).toEqual({ bad: "corrupt", bytes: "corrupt", dup: "corrupt", good: "none", stamp: "corrupt" });
  for (const entry of memories.filter((memory) => memory.error)) {
    expect([entry.facts, entry.updated]).toEqual([0, null]);
  }
});

test("reads below a document file", async () => {
  await createMemoryStore("p", ["map"], options);
  await applyMemoryOps("p", [{ op: "write_doc", path: "map/a.md", text: "doc" }], options);
  const text = await readMemories("p", ["map/a.md/x", "map/a.md/y.md"], options);
  expect(text).toContain("## map/a.md/x — not_found");
  expect(text).toContain("## map/a.md/y.md — not_found");
});

test("symlinks out of the root are invalid_path", async () => {
  const outside = join(directory, "outside");
  await mkdir(outside);
  await createMemoryStore("p", ["map"], options);
  await rm(join(root, "p/map"), { recursive: true });
  await symlink(outside, join(root, "p/map"));
  await createMemoryStore("q", [], { root: outside });
  await symlink(join(outside, "q"), join(root, "q"));

  const [doc, memory] = (await readMemories("p", ["map/a.md", "map/x"], options)).split("\n\n");
  expect(doc).toContain("## map/a.md — invalid_path");
  expect(memory).toContain("## map/x — invalid_path");
  expect(await errorCode(readMemory("q", "m", options))).toBe("invalid_path");
  expect(await errorCode(listMemories("p", "map", options))).toBe("invalid_path");
});

test("ts/store/index.ts exports exactly the store API values", () => {
  expect(Object.keys(store).sort()).toEqual([
    "applyMemoryOps", "createMemoryStore", "defaultRoot", "listMemories",
    "readDocument", "readMemories", "readMemory", "renderList",
  ]);
});

test("readDocument returns a document's text exactly as stored", async () => {
  await createMemoryStore("p", ["map"], options);
  await mkdir(join(root, "p", "map"), { recursive: true });
  const text = "# Title\n\nbody\n\n\n";
  await writeFile(join(root, "p", "top.md"), text);
  await writeFile(join(root, "p", "map", "doc.md"), text);
  expect(await readDocument("p", "top.md", options)).toBe(text);
  expect(await readDocument("p", "map/doc.md", options)).toBe(text);
});

test("readDocument fails by code", async () => {
  await createMemoryStore("p", ["map"], options);
  await mkdir(join(root, "p", "folder.md"));
  await mkdir(join(root, "p", "other"));
  await writeFile(join(root, "p", "bad.md"), new Uint8Array([0xff, 0xfe]));
  await writeFile(join(root, "p", "other", "doc.md"), "text");
  const cases: [() => Promise<unknown>, string][] = [
    [() => readDocument("p", "missing.md", options), "not_found"],
    [() => readDocument("p", "folder.md", options), "not_found"],
    [() => readDocument("p", "bad.md", options), "corrupt"],
    [() => readDocument("p", "map/auth", options), "invalid_path"],
    [() => readDocument("p", "../x.md", options), "invalid_path"],
    [() => readDocument("p", "other/doc.md", options), "undeclared_directory"],
    [() => readDocument("absent", "doc.md", options), "memory_store_missing"],
  ];
  for (const [call, code] of cases) expect(await errorCode(call())).toBe(code);
});

test("readMemory refuses undeclared directories; readMemories renders them as before", async () => {
  await createMemoryStore("p", ["map"], options);
  await createMemoryStore("p/map/nested", [], options);
  await add("p", "top", "fact", "Top");
  await mkdir(join(root, "p", "other"));
  await writeFile(join(root, "p", "other", "auth.json"), JSON.stringify({ description: "Auth", facts: [] }));
  const cases: [() => Promise<unknown>, string][] = [
    [() => readMemory("p", "other/auth", options), "undeclared_directory"],
    [() => readMemory("p", "other/missing", options), "undeclared_directory"],
    [() => readMemory("p", "map/nested/x", options), "undeclared_directory"],
  ];
  for (const [call, code] of cases) expect(await errorCode(call())).toBe(code);
  expect((await readMemory("p", "top", options)).facts.map((fact) => fact.text)).toEqual(["fact"]);
  expect(await readMemories("p", ["other/auth"], options)).toBe("## other/auth — Auth\n(no facts)\n");
  expect(await readMemories("p", ["other/missing"], options)).toStartWith("## other/missing — not_found:");
});
