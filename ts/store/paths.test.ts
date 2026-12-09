import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStoreError } from "../util.ts";
import {
  MARKER, checkWritable, defaultRoot, insideRoot, isDirectory, isDocument, isFile, isMemoryStore,
  readDirectories, resolveRoot, splitPath, storeDir, targetFile,
} from "./paths.ts";

let temp: string;
let root: string;

beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), "paths-test-"));
  root = join(temp, "root");
});
afterEach(async () => {
  await rm(temp, { recursive: true, force: true });
});

async function errorCode(action: () => unknown): Promise<string> {
  try {
    await action();
  } catch (error) {
    if (error instanceof MemoryStoreError) return error.code;
    throw error;
  }
  throw new Error("expected a MemoryStoreError");
}

async function makeStore(folder: string, directories: string[] = []): Promise<void> {
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, MARKER), JSON.stringify({ directories }));
}

/** Run `action` with environment variables set (undefined = unset), restoring them afterwards. */
function withEnvironment(variables: Record<string, string | undefined>, action: () => void): void {
  const previous = Object.fromEntries(Object.keys(variables).map((name) => [name, process.env[name]]));
  const assign = (values: Record<string, string | undefined>): void => {
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
  try {
    assign(variables);
    action();
  } finally {
    assign(previous);
  }
}

test("splitPath splits valid paths into segments", () => {
  const table: [string, string[]][] = [
    ["auth", ["auth"]],
    ["map/auth", ["map", "auth"]],
    ["gigachad-bot/memory-store-v1", ["gigachad-bot", "memory-store-v1"]],
    ["run/contract.md", ["run", "contract.md"]],
    ["a/b/c_d.e-f", ["a", "b", "c_d.e-f"]],
  ];
  for (const [path, segments] of table) expect(splitPath(path)).toEqual(segments);
});

test("splitPath rejects escapes, bad segments and non-strings", async () => {
  const invalid: unknown[] = [
    "", "/abs", "/etc/passwd", "..", "a/../b", "a/..", ".", "a/./b", ".locks", "a/.memory_store", "a//b", "a/", "a b",
    null, undefined, 5,
  ];
  for (const path of invalid) expect(await errorCode(() => splitPath(path))).toBe("invalid_path");
});

test("defaultRoot and resolveRoot follow MEMORY_STORE_ROOT and expand ~", () => {
  const old = process.env.MEMORY_STORE_ROOT;
  try {
    process.env.MEMORY_STORE_ROOT = temp;
    expect(defaultRoot()).toBe(temp);
    process.env.MEMORY_STORE_ROOT = "~/x";
    expect(defaultRoot()).toBe(join(homedir(), "x"));
    withEnvironment({ NODE_ENV: "production" }, () => {
      process.env.MEMORY_STORE_ROOT = "";
      expect(defaultRoot()).toBe(join(homedir(), ".pi", "memory_store"));
      delete process.env.MEMORY_STORE_ROOT;
      expect(defaultRoot()).toBe(join(homedir(), ".pi", "memory_store"));
      expect(resolveRoot(undefined)).toBe(defaultRoot());
    });
    expect(resolveRoot("~/y")).toBe(join(homedir(), "y"));
    expect(resolveRoot("rel/dir")).toBe("rel/dir");
  } finally {
    if (old === undefined) delete process.env.MEMORY_STORE_ROOT;
    else process.env.MEMORY_STORE_ROOT = old;
  }
});

test("a test run refuses the real root, other runs resolve it as before", () => {
  const realRoot = join(homedir(), ".pi", "memory_store");
  const table: { memoryStoreRoot: string | undefined; explicitRoot: string | undefined; resolved: string }[] = [
    { memoryStoreRoot: undefined, explicitRoot: undefined, resolved: realRoot },
    { memoryStoreRoot: "", explicitRoot: undefined, resolved: realRoot },
    { memoryStoreRoot: realRoot, explicitRoot: undefined, resolved: realRoot },
    { memoryStoreRoot: "~/.pi/memory_store", explicitRoot: undefined, resolved: realRoot },
    { memoryStoreRoot: temp, explicitRoot: realRoot, resolved: realRoot },
    { memoryStoreRoot: temp, explicitRoot: "~/.pi/memory_store", resolved: realRoot },
    { memoryStoreRoot: temp, explicitRoot: undefined, resolved: temp },
    { memoryStoreRoot: undefined, explicitRoot: temp, resolved: temp },
  ];
  for (const nodeEnvironment of ["test", "production"]) {
    for (const { memoryStoreRoot, explicitRoot, resolved } of table) {
      const isRefused = nodeEnvironment === "test" && resolved === realRoot;
      const calls = explicitRoot === undefined
        ? [() => defaultRoot(), () => resolveRoot(undefined)]
        : [() => resolveRoot(explicitRoot)];
      withEnvironment({ NODE_ENV: nodeEnvironment, MEMORY_STORE_ROOT: memoryStoreRoot }, () => {
        for (const call of calls) {
          if (isRefused) expect(call).toThrow(expect.objectContaining({ code: "refused" }));
          else expect(call()).toBe(resolved);
        }
      });
    }
  }
});

test("targetFile and isDocument tell memories from documents", () => {
  expect(targetFile(root, ["map", "auth"])).toBe(join(root, "map", "auth.json"));
  expect(targetFile(root, ["run", "contract.md"])).toBe(join(root, "run", "contract.md"));
  expect(isDocument("map/auth")).toBe(false);
  expect(isDocument("run/contract.md")).toBe(true);
});

test("storeDir requires a marker", async () => {
  expect(await errorCode(() => storeDir(root, "plain"))).toBe("memory_store_missing");
  const plain = join(root, "plain");
  await mkdir(plain, { recursive: true });
  expect(await errorCode(() => storeDir(root, "plain"))).toBe("memory_store_missing");
  expect(await isMemoryStore(plain)).toBe(false);
  await makeStore(plain);
  expect(await storeDir(root, "plain")).toBe(plain);
  expect(await isMemoryStore(plain)).toBe(true);
});

test("readDirectories reads the marker strictly", async () => {
  const store = join(root, "p");
  await mkdir(store, { recursive: true });
  expect(await errorCode(() => readDirectories(store))).toBe("memory_store_missing");
  for (const text of ["{not json", "[]", '{"directories": [1]}']) {
    await writeFile(join(store, MARKER), text);
    expect(await errorCode(() => readDirectories(store))).toBe("corrupt");
  }
  await writeFile(join(store, MARKER), '{"directories": ["map", "run"]}');
  expect(await readDirectories(store)).toEqual(["map", "run"]);
});

test("checkWritable allows top level and declared directories only", async () => {
  const store = join(root, "p");
  await makeStore(store, ["map"]);
  await makeStore(join(store, "map", "nested"));
  await checkWritable(store, ["top"]);
  await checkWritable(store, ["map", "auth"]);
  await checkWritable(store, ["map", "sub", "auth"]);
  for (const segments of [["mpa", "auth"], ["map", "nested", "x"]]) {
    expect(await errorCode(() => checkWritable(store, segments))).toBe("undeclared_directory");
  }
});

test("insideRoot refuses symlinks out of the root", async () => {
  const outside = join(temp, "outside");
  await mkdir(outside);
  await mkdir(root);
  await symlink(root, join(root, "in"));
  await symlink(outside, join(root, "out"));
  await symlink(join(temp, "nowhere"), join(root, "dangling"));
  await writeFile(join(root, "file"), "x");
  const realRoot = join(temp, "real");
  const linkedRoot = join(temp, "linked");
  await mkdir(realRoot);
  await symlink(realRoot, linkedRoot);

  for (const path of [join(root, "in", "x.json"), join(root, "missing", "deep", "x.json"), join(root, "file", "x.json")]) {
    expect(await insideRoot(root, path)).toBe(path);
  }
  const linkedPath = join(linkedRoot, "p", "m.json");
  expect(await insideRoot(linkedRoot, linkedPath)).toBe(linkedPath);
  const missingRoot = join(temp, "absent");
  expect(await insideRoot(missingRoot, join(missingRoot, "a", "b"))).toBe(join(missingRoot, "a", "b"));
  for (const name of ["out", "dangling"]) {
    expect(await errorCode(() => insideRoot(root, join(root, name, "x.json")))).toBe("invalid_path");
  }
});

test("isFile and isDirectory follow symlinks", async () => {
  const file = join(temp, "f");
  const folder = join(temp, "d");
  await writeFile(file, "x");
  await mkdir(folder);
  await symlink(file, join(temp, "lf"));
  await symlink(folder, join(temp, "ld"));
  await symlink(join(temp, "none"), join(temp, "dangling"));
  for (const path of [file, join(temp, "lf")]) {
    expect([await isFile(path), await isDirectory(path)]).toEqual([true, false]);
  }
  for (const path of [folder, join(temp, "ld")]) {
    expect([await isFile(path), await isDirectory(path)]).toEqual([false, true]);
  }
  for (const path of [join(temp, "dangling"), join(temp, "missing")]) {
    expect([await isFile(path), await isDirectory(path)]).toEqual([false, false]);
  }
});
