import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("the library entry loads", async () => {
  expect(await import("./index.ts")).toBeDefined();
});

const CONSUMER = `
import { join } from "node:path";
import { createMemoryStore, defaultRoot, Log, record, line, schema, withLock, writeAtomic, MemoryStoreError } from "memory-store";

const note = record("note", { describe: "A note.", fields: { title: line() } });
await createMemoryStore("demo", ["run"]);
const log = new Log(note, join(defaultRoot(), "demo", "run", "notes.jsonl"), { user: schema({ fields: [note.fields.title] }) });
await log.add({ title: "Hello from consumer" }, "consumer");
const rendered = await log.render("user");
await withLock(join(process.argv[2], "out.lock"), "busy", 1000, () => writeAtomic(join(process.argv[2], "out.md"), rendered));
console.log(JSON.stringify({ isError: new MemoryStoreError("invalid", "x") instanceof Error }));
`;

test("the bare specifier `memory-store` resolves through package.json exports in a spawned process", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "memory-store-consumer-"));
  try {
    await writeFile(join(tempDir, "package.json"), JSON.stringify({ name: "consumer", private: true, type: "module" }));
    await mkdir(join(tempDir, "node_modules"));
    await symlink(join(import.meta.dir, ".."), join(tempDir, "node_modules", "memory-store"), "dir");
    await writeFile(join(tempDir, "consumer.ts"), CONSUMER);
    const outDir = join(tempDir, "out");
    const rootDir = join(tempDir, "root");

    const child = Bun.spawn([process.execPath, "--no-install", "consumer.ts", outDir], {
      cwd: tempDir,
      env: { ...process.env, MEMORY_STORE_ROOT: rootDir },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);

    expect(exitCode, stderr).toBe(0);
    expect(JSON.parse(stdout)).toEqual({ isError: true });
    expect(await readFile(join(outDir, "out.md"), "utf8")).toContain("Hello from consumer");
    expect(existsSync(join(rootDir, "demo", "run", "notes.jsonl"))).toBe(true);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
