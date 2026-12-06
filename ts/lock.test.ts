import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lockFile, lockHeld, procStart, unlockFile, withLock } from "./lock.ts";
import { MemoryStoreError } from "./util.ts";

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "lock-test-"));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

async function ownLine(): Promise<string> {
  return `${process.pid} ${await procStart(process.pid)}\n`;
}

async function initLine(): Promise<string> {
  return `1 ${await procStart(1)}\n`;
}

async function exitedPid(): Promise<number> {
  const child = Bun.spawn(["true"]);
  await child.exited;
  return child.pid;
}

async function expectBusy(promise: Promise<unknown>, message?: string): Promise<void> {
  const error = await promise.then(() => null, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(MemoryStoreError);
  expect((error as MemoryStoreError).code).toBe("busy");
  if (message !== undefined) expect((error as MemoryStoreError).message).toBe(message);
}

describe("lockFile, lockHeld, unlockFile", () => {
  test("lock, busy, unlock, relock in a new directory", async () => {
    const path = join(directory, "nested", "a.pidlock");
    await lockFile(path, "held");
    expect(await readFile(path, "utf8")).toBe(await ownLine());
    expect(await lockHeld(path)).toBe(true);
    await expectBusy(lockFile(path, "held"), "held");
    await unlockFile(path);
    expect(await Bun.file(path).exists()).toBe(false);
    expect(await lockHeld(path)).toBe(false);
    await lockFile(path, "held");
    const leftovers = (await readdir(join(directory, "nested"))).filter((name) => name.endsWith(".tmp"));
    expect(leftovers).toEqual([]);
  });

  test.each([
    ["a pid that does not run", async () => `${await exitedPid()} 12345\n`],
    ["this pid with a wrong start time", async () => `${process.pid} 0\n`],
    ["an empty file", async () => ""],
  ])("takes over a stale lock: %s", async (_case, content) => {
    const path = join(directory, "a.pidlock");
    await writeFile(path, await content());
    await lockFile(path, "held");
    expect(await readFile(path, "utf8")).toBe(await ownLine());
  });

  test("unlockFile leaves another live holder's lock", async () => {
    const path = join(directory, "a.pidlock");
    const line = await initLine();
    await writeFile(path, line);
    await unlockFile(path);
    expect(await readFile(path, "utf8")).toBe(line);
    await expectBusy(lockFile(path, "held"));
  });
});

describe("withLock", () => {
  test("returns the value or rethrows, and unlocks in both cases", async () => {
    const path = join(directory, "a.pidlock");
    expect(await withLock(path, "held", 1000, async () => 42)).toBe(42);
    expect(await Bun.file(path).exists()).toBe(false);
    const failure = new Error("act failed");
    await expect(withLock(path, "held", 1000, async () => { throw failure; })).rejects.toBe(failure);
    expect(await Bun.file(path).exists()).toBe(false);
  });

  test("gives up on a live holder after waitMs or on abort", async () => {
    const path = join(directory, "a.pidlock");
    await writeFile(path, await initLine());
    let actRuns = 0;
    const act = async () => { actRuns += 1; };
    await expectBusy(withLock(path, "held", 60, act));
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    const started = Date.now();
    await expectBusy(withLock(path, "held", 30_000, act, controller.signal));
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(actRuns).toBe(0);
  });
});

describe("withLock across processes", () => {
  test("4 processes increment a counter 25 times each without a lost update", async () => {
    const counter = join(directory, "counter");
    const lock = join(directory, "counter.pidlock");
    const worker = join(directory, "worker.ts");
    await writeFile(counter, "0");
    await writeFile(worker, `
import { readFile, writeFile } from "node:fs/promises";
import { withLock } from ${JSON.stringify(join(import.meta.dir, "lock.ts"))};
const [counter, lock] = process.argv.slice(2);
for (let round = 0; round < 25; round += 1) {
  await withLock(lock, "busy", 30000, async () => {
    const value = Number(await readFile(counter, "utf8"));
    await Bun.sleep(0);
    await writeFile(counter, String(value + 1));
  });
}
`);
    const children = Array.from({ length: 4 }, () =>
      Bun.spawn([process.execPath, worker, counter, lock], { stdout: "inherit", stderr: "inherit" }));
    try {
      expect(await Promise.all(children.map((child) => child.exited))).toEqual([0, 0, 0, 0]);
    } finally {
      for (const child of children) child.kill();
    }
    expect(await readFile(counter, "utf8")).toBe("100");
    expect(await Bun.file(lock).exists()).toBe(false);
  }, 60_000);
});
