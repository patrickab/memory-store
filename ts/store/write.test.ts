import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lockFile, unlockFile } from "../lock.ts";
import { MemoryStoreError } from "../util.ts";
import { applyMemoryOps, createMemoryStore, type MemoryOpResult, moveMemoryStore } from "./write.ts";

let directory: string;
let root: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "store-write-test-"));
  root = join(directory, "root");
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

async function errorCode(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(() => null, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(MemoryStoreError);
  return (error as MemoryStoreError).code;
}

function errors(results: MemoryOpResult[]): (string | null)[] {
  return results.map((result) => (result.ok ? null : result.error));
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false);
}

async function readJson(path: string): Promise<any> {
  return JSON.parse(await readFile(path, "utf8"));
}

function mode(path: string): Promise<number> {
  return stat(path).then((stats) => stats.mode & 0o777);
}

async function add(store: string, path: string, text: string, description?: string): Promise<MemoryOpResult> {
  const [result] = await applyMemoryOps(store, [{ op: "add", path, text, description }], { root });
  return result!;
}

async function addId(store: string, path: string, text: string, description?: string): Promise<string> {
  const result = await add(store, path, text, description);
  if (!result.ok) throw new Error(`add failed: ${result.message}`);
  return result.id!;
}

describe("createMemoryStore", () => {
  test("is idempotent, creates parents and adds directories", async () => {
    expect(await createMemoryStore("proj/run1", ["map", "handoffs"], { root }))
      .toEqual({ memoryStore: "proj/run1", directories: ["handoffs", "map"] });
    const all = { memoryStore: "proj/run1", directories: ["handoffs", "map", "run"] };
    expect(await createMemoryStore("proj/run1", ["run"], { root })).toEqual(all);
    expect(await createMemoryStore("proj/run1", [], { root })).toEqual(all);
    const marker = join(root, "proj/run1/.memory_store");
    const expected = { directories: ["handoffs", "map", "run"] };
    expect(await readFile(marker, "utf8")).toBe(JSON.stringify(expected, null, 2) + "\n");
    for (const folder of expected.directories) expect((await stat(join(root, "proj/run1", folder))).isDirectory()).toBe(true);
    expect(await exists(join(root, "proj/.memory_store"))).toBe(false);
  });

  test("rejects bad paths", async () => {
    const rows: [string, string[]][] = [["../x", []], ["/abs", []], ["ok", ["a/b"]], ["ok", [".locks"]]];
    for (const [store, directories] of rows) {
      expect(await errorCode(createMemoryStore(store, directories, { root }))).toBe("invalid_path");
    }
    expect(await exists(root)).toBe(false);
    await createMemoryStore("p", [], { root });
    await applyMemoryOps("p", [
      { op: "write_doc", path: "notes.md", text: "x" },
      { op: "add", path: "m", text: "f", description: "d" },
    ], { root });
    expect(await errorCode(createMemoryStore("p", ["notes.md"], { root }))).toBe("invalid_path");
    expect(await errorCode(createMemoryStore("p/m.json/sub", [], { root }))).toBe("invalid_path");
  });

  test("root and folders are 0700, files 0600", async () => {
    const oldUmask = process.umask(0o022);
    try {
      await createMemoryStore("user", [], { root });
      await add("user", "profile", "fact", "Profile");
      await applyMemoryOps("user", [{ op: "write_doc", path: "notes.md", text: "n" }], { root });
    } finally {
      process.umask(oldUmask);
    }
    for (const folder of [root, join(root, ".locks"), join(root, "user")]) expect(await mode(folder)).toBe(0o700);
    for (const file of ["profile.json", "notes.md", ".memory_store"]) expect(await mode(join(root, "user", file))).toBe(0o600);
    expect((await readdir(join(root, ".locks"))).filter((name) => name.endsWith(".lock"))).toEqual([]);
  });

  test("default root comes from MEMORY_STORE_ROOT", async () => {
    const oldRoot = process.env.MEMORY_STORE_ROOT;
    process.env.MEMORY_STORE_ROOT = root;
    try {
      await createMemoryStore("user");
    } finally {
      if (oldRoot === undefined) delete process.env.MEMORY_STORE_ROOT;
      else process.env.MEMORY_STORE_ROOT = oldRoot;
    }
    expect((await stat(join(root, "user/.memory_store"))).isFile()).toBe(true);
  });
});

describe("applyMemoryOps", () => {
  test("a missing memory_store fails before creating anything; a symlinked store fails", async () => {
    await mkdir(root);
    expect(await errorCode(applyMemoryOps("nope", [{ op: "add", path: "m", text: "t", description: "d" }], { root })))
      .toBe("memory_store_missing");
    expect(await exists(join(root, "nope"))).toBe(false);
    expect(await exists(join(root, ".locks"))).toBe(false);
    const outside = join(directory, "outside");
    await createMemoryStore("q", [], { root: outside });
    await symlink(join(outside, "q"), join(root, "q"));
    expect(await errorCode(applyMemoryOps("q", [{ op: "add", path: "m", text: "t", description: "d" }], { root })))
      .toBe("invalid_path");
  });

  test("undeclared directory or nested store fails", async () => {
    await createMemoryStore("p", ["map"], { root });
    await createMemoryStore("p/child", [], { root });
    const results = await applyMemoryOps("p", ["mpa/auth", "child/x", "map/auth", "map/deep/auth"]
      .map((path) => ({ op: "add", path, text: "t", description: "d" })), { root });
    expect(errors(results)).toEqual(["undeclared_directory", "undeclared_directory", null, null]);
    expect(await exists(join(root, "p/mpa"))).toBe(false);
    expect(await exists(join(root, "p/child/x.json"))).toBe(false);
    expect((await stat(join(root, "p/map/deep/auth.json"))).isFile()).toBe(true);
  });

  test("add requires a description for a new memory and updates it", async () => {
    await createMemoryStore("p", [], { root });
    const file = join(root, "p/m.json");
    expect(errors([await add("p", "m", "one")])).toEqual(["invalid_op"]);
    expect(await exists(file)).toBe(false);
    expect((await add("p", "m", "one", "first")).ok).toBe(true);
    expect((await add("p", "m", "two")).ok).toBe(true);
    expect((await readJson(file)).description).toBe("first");
    expect((await add("p", "m", "three", "second")).ok).toBe(true);
    const memory = await readJson(file);
    expect(memory.description).toBe("second");
    expect(memory.facts.map((fact: any) => fact.text)).toEqual(["one", "two", "three"]);
  });

  test("memory file format", async () => {
    await createMemoryStore("p", [], { root });
    const result = await add("p", "m", "Auth: sessions", "Auth");
    expect(result).toEqual({ ok: true, op: "add", path: "m", id: expect.any(String) });
    const text = await readFile(join(root, "p/m.json"), "utf8");
    expect(text.endsWith("}\n")).toBe(true);
    expect(text).toBe(JSON.stringify(JSON.parse(text), null, 2) + "\n");
    const memory = JSON.parse(text);
    expect(Object.keys(memory)).toEqual(["description", "facts"]);
    const [fact] = memory.facts;
    expect(Object.keys(fact)).toEqual(["id", "text", "created", "updated", "retired", "superseded_by"]);
    expect(fact.id).toBe((result as { id: string }).id);
    expect(fact.id).toMatch(/^[0-9a-z]{3}$/);
    expect(fact.created).toBe(fact.updated);
    expect(fact.created).toHaveLength(20);
    expect(fact.created.endsWith("Z")).toBe(true);
    expect(fact.retired).toBeNull();
    expect(fact.superseded_by).toBeNull();
  });

  test("update supersedes the old fact", async () => {
    await createMemoryStore("p", [], { root });
    const old = await addId("p", "m", "JWT", "Auth");
    const [first] = await applyMemoryOps("p", [{ op: "update", path: "m", id: old, text: "sessions" }], { root });
    expect(first!.ok).toBe(true);
    const newIdValue = (first as { id: string }).id;
    expect(newIdValue).not.toBe(old);
    const { facts } = await readJson(join(root, "p/m.json"));
    expect(facts[0].retired).toBeString();
    expect(facts[0].superseded_by).toBe(newIdValue);
    expect(facts[1]).toMatchObject({ id: newIdValue, text: "sessions", created: facts[0].created, retired: null });
    const second = await applyMemoryOps("p", [{ op: "update", path: "m", id: old, text: "again" }], { root });
    expect(errors(second)).toEqual(["retired"]);
  });

  test("retire", async () => {
    await createMemoryStore("p", [], { root });
    const keep = await addId("p", "m", "keep", "M");
    const gone = await addId("p", "m", "gone");
    expect(await applyMemoryOps("p", [{ op: "retire", path: "m", id: gone }], { root }))
      .toEqual([{ ok: true, op: "retire", path: "m", id: gone }]);
    const results = await applyMemoryOps("p", [
      { op: "retire", path: "m", id: gone },
      { op: "retire", path: "m", id: "zzz" },
      { op: "retire", path: "missing", id: keep },
    ], { root });
    expect(errors(results)).toEqual(["retired", "not_found", "not_found"]);
    const { facts } = await readJson(join(root, "p/m.json"));
    expect(facts.map((fact: any) => [fact.id, Boolean(fact.retired)])).toEqual([[keep, false], [gone, true]]);
    expect(await exists(join(root, "p/missing.json"))).toBe(false);
  });

  test("write_doc creates and replaces", async () => {
    await createMemoryStore("p", ["run"], { root });
    const file = join(root, "p/run/contract.md");
    const first = await applyMemoryOps("p", [
      { op: "write_doc", path: "run/contract.md", text: "# v1\n" },
      { op: "write_doc", path: "run/contract", text: "x" },
      { op: "add", path: "run/c.md", text: "x", description: "d" },
    ], { root });
    expect(first[0]).toEqual({ ok: true, op: "write_doc", path: "run/contract.md" });
    expect(errors(first).slice(1)).toEqual(["invalid_path", "invalid_path"]);
    expect(await readFile(file, "utf8")).toBe("# v1\n");
    const second = await applyMemoryOps("p", [
      { op: "write_doc", path: "run/contract.md", text: "# v2\n" },
      { op: "write_doc", path: "run/contract.md", text: "# v3\n" },
    ], { root });
    expect(second.map((result) => result.ok)).toEqual([true, true]);
    expect(await readFile(file, "utf8")).toBe("# v3\n");
    await applyMemoryOps("p", [{ op: "write_doc", path: "run/empty.md", text: "" }], { root });
    expect((await stat(join(root, "p/run/empty.md"))).size).toBe(0);
  });

  test("a batch with failing ops applies the rest", async () => {
    await createMemoryStore("p", ["map"], { root });
    const results = await applyMemoryOps("p", [
      { op: "add", path: "a", text: "one", description: "A" },
      { op: "bogus", path: "a" },
      { op: "update", path: "a", id: "zzz", text: "x" },
      "not an op",
      { op: "add", path: "a", text: "two" },
      { op: "add", path: "nope/b", text: "x", description: "d" },
      { op: "write_doc", path: "map/doc.md", text: "doc" },
    ], { root });
    expect(results.map((result) => result.ok)).toEqual([true, false, false, false, true, false, true]);
    expect(errors(results)).toEqual([null, "invalid_op", "not_found", "invalid_op", null, "undeclared_directory", null]);
    expect(results[3]).toMatchObject({ op: null, path: null, message: expect.any(String) });
    const { facts } = await readJson(join(root, "p/a.json"));
    expect(facts.map((fact: any) => fact.text)).toEqual(["one", "two"]);
    expect(facts[0].created).toBe(facts[1].created);
    expect(await readFile(join(root, "p/map/doc.md"), "utf8")).toBe("doc");
  });

  test("invalid ops", async () => {
    await createMemoryStore("p", [], { root });
    await addId("p", "m", "fact", "M");
    const file = join(root, "p/m.json");
    const before = await readFile(file, "utf8");
    const rows: [unknown, string][] = [
      [{ op: "add", path: "m" }, "invalid_op"],
      [{ op: "add", path: "m", text: "" }, "invalid_op"],
      [{ op: "add", path: "m", text: "t", id: "abc" }, "invalid_op"],
      [{ op: "add", path: "m", text: 5 }, "invalid_op"],
      [{ op: "update", path: "m", text: "t" }, "invalid_op"],
      [{ op: "update", path: "m", id: "abc" }, "invalid_op"],
      [{ op: "retire", path: "m" }, "invalid_op"],
      [{ op: "retire", path: "m", id: 5 }, "invalid_op"],
      [{ op: "describe", path: "m", description: 5 }, "invalid_op"],
      [{ op: "write_doc", path: "a.md" }, "invalid_op"],
      [{ op: "add", text: "t" }, "invalid_path"],
      [{ op: "add", path: 5, text: "t" }, "invalid_path"],
      [["add"], "invalid_op"],
      [null, "invalid_op"],
    ];
    for (const [op, code] of rows) expect(errors(await applyMemoryOps("p", [op], { root }))).toEqual([code]);
    expect(await readFile(file, "utf8")).toBe(before);
  });

  test("describe sets the description only", async () => {
    await createMemoryStore("p", [], { root });
    await addId("p", "m", "fact", "old");
    const file = join(root, "p/m.json");
    const factsBefore = (await readJson(file)).facts;
    expect(await applyMemoryOps("p", [{ op: "describe", path: "m", description: "new" }], { root }))
      .toEqual([{ ok: true, op: "describe", path: "m" }]);
    const memory = await readJson(file);
    expect(memory.description).toBe("new");
    expect(memory.facts).toEqual(factsBefore);
    const results = await applyMemoryOps("p", [
      { op: "describe", path: "missing", description: "d" },
      { op: "describe", path: "m", description: "" },
      { op: "describe", path: "m" },
      { op: "describe", path: "a.md", description: "d" },
    ], { root });
    expect(errors(results)).toEqual(["not_found", "invalid_op", "invalid_op", "invalid_path"]);
  });

  test("corrupt files fail only their ops", async () => {
    await createMemoryStore("p", [], { root });
    await addId("p", "good", "fact", "G");
    const dup = join(root, "p/dup.json");
    const bad = join(root, "p/bad.json");
    const fact = { id: "abc", text: "t", created: null, updated: null, retired: null, superseded_by: null };
    const dupText = JSON.stringify({ description: "", facts: [fact, fact] }, null, 2) + "\n";
    await writeFile(dup, dupText);
    await writeFile(bad, "{not json");
    const results = await applyMemoryOps("p", ["dup", "bad", "good"]
      .map((path) => ({ op: "add", path, text: "x", description: "d" })), { root });
    expect(errors(results)).toEqual(["corrupt", "corrupt", null]);
    expect(await readFile(dup, "utf8")).toBe(dupText);
    expect(await readFile(bad, "utf8")).toBe("{not json");
  });

  test("ids grow to four characters past 2000 facts", async () => {
    await createMemoryStore("p", [], { root });
    const facts = Array.from({ length: 2001 }, (_, index) => ({
      id: index.toString(36).padStart(3, "0"), text: "t", created: null, updated: null, retired: "2024-01-01T00:00:00Z", superseded_by: null,
    }));
    await writeFile(join(root, "p/big.json"), JSON.stringify({ description: "big", facts }, null, 2) + "\n");
    expect(await addId("p", "big", "new")).toHaveLength(4);
    expect((await readJson(join(root, "p/big.json"))).facts).toHaveLength(2002);
  });

  test("a failed write keeps the old file", async () => {
    await createMemoryStore("p", [], { root });
    await addId("p", "m", "one", "M");
    const folder = join(root, "p");
    const before = await readFile(join(folder, "m.json"), "utf8");
    await chmod(folder, 0o500);
    try {
      expect(errors([await add("p", "m", "two")])).toEqual(["invalid_path"]);
    } finally {
      await chmod(folder, 0o700);
    }
    expect(await readFile(join(folder, "m.json"), "utf8")).toBe(before);
    expect((await readdir(folder)).sort()).toEqual([".memory_store", "m.json"]);
  });

  test("file-system errors fail only that file's ops", async () => {
    await createMemoryStore("p", ["map", "d.json"], { root });
    await applyMemoryOps("p", [{ op: "write_doc", path: "map/a.md", text: "doc" }], { root });
    const results = await applyMemoryOps("p", ["m", "map/a.md/x"]
      .map((path) => ({ op: "add", path, text: "x", description: "d" })), { root });
    expect(errors(results)).toEqual([null, "invalid_path"]);
    expect(await exists(join(root, "p/m.json"))).toBe(true);
    expect(errors([await add("p", "d", "x", "d")])).toEqual(["invalid_path"]);
    expect(await readFile(join(root, "p/map/a.md"), "utf8")).toBe("doc");
    for (const folder of ["p", "p/map"]) {
      expect((await readdir(join(root, folder))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    }
  });

  test("symlinks out of the root are invalid_path; a symlinked root is allowed", async () => {
    await createMemoryStore("p", ["map"], { root });
    const outside = join(directory, "outside");
    await mkdir(outside);
    await rm(join(root, "p/map"), { recursive: true });
    await symlink(outside, join(root, "p/map"));
    const results = await applyMemoryOps("p", [
      { op: "add", path: "map/x", text: "x", description: "d" },
      { op: "write_doc", path: "map/a.md", text: "x" },
    ], { root });
    expect(errors(results)).toEqual(["invalid_path", "invalid_path"]);
    expect(await readdir(outside)).toEqual([]);

    const real = join(directory, "real");
    const linkedRoot = join(directory, "linked");
    await mkdir(real);
    await symlink(real, linkedRoot);
    await createMemoryStore("p", [], { root: linkedRoot });
    const [result] = await applyMemoryOps("p", [{ op: "add", path: "m", text: "x", description: "d" }], { root: linkedRoot });
    expect(result!.ok).toBe(true);
    expect((await stat(join(real, "p/m.json"))).isFile()).toBe(true);
  });

  test("concurrent adds from processes keep unique ids and all facts", async () => {
    await createMemoryStore("p", [], { root });
    const worker = join(directory, "worker.ts");
    await writeFile(worker, `
import { applyMemoryOps } from ${JSON.stringify(join(import.meta.dir, "index.ts"))};
const [root, workerNumber] = process.argv.slice(2);
for (let index = 0; index < 25; index += 1) {
  const [result] = await applyMemoryOps("p", [{ op: "add", path: "shared", text: \`w\${workerNumber}-\${index}\`, description: "Shared" }], { root });
  if (!result.ok) process.exit(1);
}
`);
    const children = Array.from({ length: 6 }, (_, workerNumber) =>
      Bun.spawn([process.execPath, worker, root, String(workerNumber)], { stdout: "inherit", stderr: "inherit" }));
    try {
      expect(await Promise.all(children.map((child) => child.exited))).toEqual([0, 0, 0, 0, 0, 0]);
    } finally {
      for (const child of children) child.kill();
    }
    const { facts } = await readJson(join(root, "p/shared.json"));
    expect(facts).toHaveLength(150);
    expect(new Set(facts.map((fact: any) => fact.id)).size).toBe(150);
    const expectedTexts = Array.from({ length: 150 }, (_, index) => `w${Math.floor(index / 25)}-${index % 25}`).sort();
    expect(facts.map((fact: any) => fact.text).sort()).toEqual(expectedTexts);
    expect((await readdir(join(root, "p"))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    expect(await exists(join(root, ".locks/root.pidlock"))).toBe(false);
  }, 60_000);

  test("overlapping calls of one process are serialized; first creates race on a fresh root", async () => {
    await createMemoryStore("p", [], { root });
    const results = await Promise.all(Array.from({ length: 20 }, (_, index) => add("p", "shared", `f${index}`, "Shared")));
    expect(results.every((result) => result.ok)).toBe(true);
    const { facts } = await readJson(join(root, "p/shared.json"));
    expect(facts).toHaveLength(20);
    expect(new Set(facts.map((fact: any) => fact.id)).size).toBe(20);

    const freshRoot = join(directory, "fresh");
    const names = Array.from({ length: 8 }, (_, index) => `s${index}`);
    await Promise.all(names.map((name) => createMemoryStore(name, [], { root: freshRoot })));
    for (const name of names) expect((await stat(join(freshRoot, name, ".memory_store"))).isFile()).toBe(true);
  });
});

describe("moveMemoryStore", () => {
  test("moves a store and checks its target", async () => {
    await createMemoryStore("old-name", ["map"], { root });
    await addId("old-name", "map/x", "fact", "X");
    await createMemoryStore("other", [], { root });
    await moveMemoryStore("old-name", "group/new-name", { root });
    expect(await exists(join(root, "old-name"))).toBe(false);
    expect((await stat(join(root, "group/new-name/.memory_store"))).isFile()).toBe(true);
    expect((await readJson(join(root, "group/new-name/map/x.json"))).facts[0].text).toBe("fact");
    expect(await errorCode(moveMemoryStore("missing", "x", { root }))).toBe("memory_store_missing");
    expect(await errorCode(moveMemoryStore("other", "group/new-name", { root }))).toBe("invalid_op");
    expect(await errorCode(moveMemoryStore("other", "other/inner", { root }))).toBe("invalid_path");
    expect(await errorCode(moveMemoryStore("other", "other", { root }))).toBe("invalid_path");
    expect((await stat(join(root, "other/.memory_store"))).isFile()).toBe(true);
  });

  test("waits for a running writer", async () => {
    await createMemoryStore("old", [], { root });
    await addId("old", "m", "fact", "M");
    const lock = join(root, ".locks/root.pidlock");
    await lockFile(lock, "held by the test");
    let move: Promise<void>;
    try {
      move = moveMemoryStore("old", "new", { root });
      await Bun.sleep(100);
      expect(await exists(join(root, "old"))).toBe(true);
      expect(await exists(join(root, "new"))).toBe(false);
    } finally {
      await unlockFile(lock);
    }
    await move;
    expect(await exists(join(root, "old"))).toBe(false);
    expect((await readJson(join(root, "new/m.json"))).facts[0].text).toBe("fact");
    expect(await errorCode(applyMemoryOps("old", [{ op: "add", path: "m", text: "x" }], { root }))).toBe("memory_store_missing");
  });
});
