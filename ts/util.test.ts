import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ifMissing, isBusy, jsonLines, MemoryStoreError, writeAtomic } from "./util.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "util-test-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

test("jsonLines keeps only complete JSON objects", () => {
  const text = '{"a":1}\n\n[1]\n5\n{"b":2}\n{"c":';
  expect(jsonLines(text)).toEqual([{ a: 1 }, { b: 2 }]);
});

test("ifMissing falls back on ENOENT and rethrows other errors", async () => {
  expect(await ifMissing(readFile(join(dir, "none")), "fallback")).toBe("fallback");
  await expect(ifMissing(readFile(dir), "fallback")).rejects.toMatchObject({ code: "EISDIR" });
});

test("writeAtomic creates the parent, replaces content and applies mode", async () => {
  const path = join(dir, "sub", "file.txt");
  await writeAtomic(path, "one");
  expect(await readFile(path, "utf8")).toBe("one");
  await writeAtomic(path, "two", 0o600);
  expect(await readFile(path, "utf8")).toBe("two");
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  expect((await readdir(join(dir, "sub"))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});

test("writeAtomic leaves no temp file when the target is a non-empty directory", async () => {
  const path = join(dir, "target");
  await mkdir(path);
  await writeFile(join(path, "child"), "x");
  await expect(writeAtomic(path, "text")).rejects.toThrow();
  expect((await readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});

test("MemoryStoreError carries its code and isBusy detects busy only", () => {
  const busy = new MemoryStoreError("busy", "x is busy");
  const invalid = new MemoryStoreError("invalid", "bad");
  expect(busy.code).toBe("busy");
  expect(busy.message).toBe("x is busy");
  expect(busy.name).toBe("MemoryStoreError");
  expect(busy).toBeInstanceOf(Error);
  expect([isBusy(busy), isBusy(invalid), isBusy(new Error("busy"))]).toEqual([true, false, false]);
});
