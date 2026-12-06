import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "./main.ts";

const MAIN_PATH = join(import.meta.dir, "main.ts");

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "memory-store-cli-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const cli = (...argv: string[]) => runCli(["--root", root, ...argv]);

describe("usage", () => {
  const usageCases: string[][] = [
    [], ["frobnicate"], ["tui"], ["create"], ["read", "demo"], ["ls", "a", "b", "c"], ["apply", "demo", "extra"],
    ["--bogus", "ls"], ["ls", "--no-ids"], ["create", "demo", "--ops", "[]"],
  ];
  test.each(usageCases)("usage error %p", async (...argv) => {
    const output = await cli(...argv);
    expect(output.exitCode).toBe(2);
    expect(output.stdout).toBe("");
    expect(output.stderr.trimEnd().split("\n").at(-1)).toStartWith("memory-store: error: ");
    expect(await readdir(root)).toEqual([]);
  });

  test("--root as the last argument", async () => {
    const output = await runCli(["ls", "--root"]);
    expect(output.exitCode).toBe(2);
    expect(output.stderr.trimEnd().split("\n").at(-1)).toStartWith("memory-store: error: ");
  });

  const helpCases: string[][] = [["--help"], ["-h"], ["ls", "--help"], ["bogus", "--help"], ["apply", "demo", "--ops", "-h"]];
  test.each(helpCases)("help %p", async (...argv) => {
    const output = await cli(...argv);
    expect(output.exitCode).toBe(0);
    expect(output.stdout).not.toBe("");
    expect(output.stderr).toBe("");
  });
});

describe("options and apply output", () => {
  beforeEach(async () => {
    await cli("create", "demo");
  });

  test("empty and malformed ops", async () => {
    expect(await cli("apply", "demo", "--ops", "[]")).toEqual({ exitCode: 0, stdout: "(no ops)\n", stderr: "" });
    const output = await cli("apply", "demo", "--ops", '[5, {"op": "add"}]');
    expect(output.exitCode).toBe(1);
    const [first, second] = output.stdout.split("\n");
    expect(first).toMatch(/^failed None None: [a-z_]+: /);
    expect(second).toMatch(/^failed add None: [a-z_]+: /);
    expect(output.stderr).toBe("error: 2 of 2 ops failed\n");
  });

  test("equals form and option positions", async () => {
    const ops = JSON.stringify([{ op: "add", path: "notes", text: "hello", description: "Notes" }]);
    const added = await cli("apply", "demo", `--ops=${ops}`);
    expect(added.exitCode).toBe(0);
    expect(added.stdout).toStartWith("ok add notes ");
    const rootAfter = await runCli(["apply", "demo", "--ops", ops, "--root", root]);
    expect(rootAfter.exitCode).toBe(0);
    const read = await cli("read", "--no-ids", "demo", "notes");
    expect(read).toEqual({ exitCode: 0, stdout: "## notes — Notes\n- hello\n- hello\n", stderr: "" });
  });

  test("create without directories and ls of the root", async () => {
    expect(await cli("create", "bare")).toEqual({
      exitCode: 0, stdout: "memory_store bare · directories: (none)\n", stderr: "",
    });
    expect((await cli("ls", "")).stdout).toBe("memory_stores: bare, demo\n");
  });
});

test("create, ls, apply, read", async () => {
  expect(await cli("create", "demo", "map", "run")).toEqual({
    exitCode: 0, stdout: "memory_store demo · directories: map, run\n", stderr: "",
  });
  const ops = JSON.stringify([
    { op: "add", path: "map/auth", text: "Auth: server sessions", description: "Auth" },
    { op: "write_doc", path: "run/contract.md", text: "# Contract\n" },
  ]);
  const applied = await cli("apply", "demo", "--ops", ops);
  expect(applied.exitCode).toBe(0);
  const [first, second] = applied.stdout.trimEnd().split("\n");
  expect(first).toStartWith("ok add map/auth ");
  expect(second).toBe("ok write_doc run/contract.md");
  const factId = first!.split(" ").at(-1);
  expect((await cli("ls")).stdout).toBe("memory_stores: demo\n");
  expect((await cli("ls", "demo", "map")).stdout).toContain("- map/auth — Auth · 1 facts");
  expect((await cli("read", "demo", "map/auth", "run/contract.md")).stdout).toBe(
    `## map/auth — Auth\n- [${factId}] Auth: server sessions\n\n## run/contract.md\n# Contract\n`,
  );
  expect((await cli("read", "demo", "map/auth", "--no-ids")).stdout).toEndWith("- Auth: server sessions\n");
});

test("apply reads stdin and fails on a failed op", async () => {
  await cli("create", "demo");
  const ops = [{ op: "add", path: "notes", text: "x", description: "Notes" }, { op: "retire", path: "notes" }];
  const output = await runCli(["--root", root, "apply", "demo"], async () => JSON.stringify(ops));
  expect(output.exitCode).toBe(1);
  const lines = output.stdout.split("\n");
  expect(lines[0]).toStartWith("ok add notes ");
  expect(lines[1]).toStartWith("failed retire notes: ");
  expect(output.stderr).toBe("error: 1 of 2 ops failed\n");
  const memory = JSON.parse(await readFile(join(root, "demo", "notes.json"), "utf8"));
  expect(memory.facts[0].text).toBe("x");
});

test("errors exit 1 on stderr", async () => {
  expect(await cli("ls", "missing")).toEqual({
    exitCode: 1, stdout: "", stderr: "error: memory_store_missing: no memory_store at missing\n",
  });
  await cli("create", "demo");
  const notJson = await cli("apply", "demo", "--ops", "not json");
  expect(notJson.exitCode).toBe(1);
  expect(notJson.stderr).toStartWith("error: invalid_json: ");
  expect(await cli("apply", "demo", "--ops", "{}")).toEqual({
    exitCode: 1, stdout: "", stderr: "error: invalid_json: ops must be a JSON list\n",
  });
  expect((await readdir(join(root, "demo"))).filter((name) => name.endsWith(".json"))).toEqual([]);
});

test("process: root from the environment, stdin and a large document through a pipe", async () => {
  const env = { ...process.env, MEMORY_STORE_ROOT: root };
  const spawn = async (argv: string[], stdin?: string) => {
    const child = Bun.spawn([process.execPath, MAIN_PATH, ...argv], {
      env, stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin), stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    return { exitCode, stdout, stderr };
  };

  expect((await spawn(["create", "user"])).exitCode).toBe(0);
  expect((await stat(join(root, "user", ".memory_store"))).isFile()).toBe(true);

  const documentText = "x".repeat(1024 * 1024 - 1) + "\n";
  const ops = JSON.stringify([{ op: "write_doc", path: "big.md", text: documentText }]);
  expect((await spawn(["apply", "user"], ops)).exitCode).toBe(0);

  const read = await spawn(["read", "user", "big.md"]);
  expect(read.exitCode).toBe(0);
  expect(read.stdout).toBe(`## big.md\n${documentText}`);

  const missing = await spawn(["ls", "nothere"]);
  expect(missing.exitCode).toBe(1);
  expect(missing.stdout).toBe("");
  expect(missing.stderr).toStartWith("error: memory_store_missing: ");
});

describe("render", () => {
  const LIBRARY_PATH = join(import.meta.dir, "..", "index.ts");
  let moduleDirectory: string;
  let target: string;
  let moduleCount = 0;
  beforeEach(async () => {
    moduleDirectory = await mkdtemp(join(tmpdir(), "memory-store-plugins-"));
    target = join(moduleDirectory, "target");
    await cli("create", "demo", "run");
  });
  afterEach(async () => {
    await rm(moduleDirectory, { recursive: true, force: true });
  });

  /** A fresh module file with `source` after the library import (Bun caches modules by path). */
  async function writeModule(source: string): Promise<string> {
    moduleCount += 1;
    const modulePath = join(moduleDirectory, `plugin-${moduleCount}.ts`);
    const header = `import { line, record } from ${JSON.stringify(LIBRARY_PATH)};\n`;
    await Bun.write(modulePath, header + source);
    return modulePath;
  }

  /** Source of a plugin expression rendering `files` (path -> text) from log `logPath`. */
  const pluginSource = (name: string, files: string[], logPath = "run/notes") => `{
    name: ${JSON.stringify(name)},
    logs: { notes: { record: record("note", { describe: "a note", fields: { title: line() } }), path: ${JSON.stringify(logPath)}, schemas: {} } },
    render: (logs) => Object.fromEntries(${JSON.stringify(files)}.map((path) => [path, logs.notes.items.map((item) => "- " + item.title + "\\n").join("")])),
  }`;

  const exists = (path: string) => stat(path).then(() => true, () => false);

  test("renders once, then reports unchanged", async () => {
    const modulePath = await writeModule(`export default ${pluginSource("notes", ["NOTES.md"])};\n`);
    const { pluginLogs } = await import("../plugin/index.ts");
    const logs = await pluginLogs((await import(modulePath)).default, "demo", { root });
    await logs.notes!.add({ title: "first" }, "tester");

    expect(await cli("render", "demo", target, "--plugin", modulePath)).toEqual({ exitCode: 0, stdout: "written NOTES.md\n", stderr: "" });
    expect(await readFile(join(target, "NOTES.md"), "utf8")).toBe("- first\n");
    expect(await cli("render", "demo", target, "--plugin", modulePath)).toEqual({ exitCode: 0, stdout: "unchanged NOTES.md\n", stderr: "" });
  });

  test("several modules, lists of plugins, path order, no files", async () => {
    const first = await writeModule(`export default [${pluginSource("b", ["b.md"])}, ${pluginSource("c", ["docs/c.md"])}];\n`);
    const second = await writeModule(`export default ${pluginSource("a", ["a.md"])};\n`);
    const empty = await writeModule(`export default ${pluginSource("none", [])};\n`);

    const output = await cli(`--plugin=${first}`, "render", "demo", target, "--plugin", second);
    expect(output).toEqual({ exitCode: 0, stdout: "written a.md\nwritten b.md\nwritten docs/c.md\n", stderr: "" });
    for (const path of ["a.md", "b.md", "docs/c.md"]) expect(await exists(join(target, path))).toBe(true);

    const otherTarget = join(moduleDirectory, "other");
    expect(await cli("render", "demo", otherTarget, "--plugin", empty)).toEqual({ exitCode: 0, stdout: "(no files)\n", stderr: "" });
    expect(await exists(otherTarget)).toBe(false);
  });

  test("failing renders leave the target untouched", async () => {
    const missing = join(moduleDirectory, "missing.ts");
    const failureCases: [string, string, string][] = [
      [missing, "demo", `error: invalid_plugin: ${missing}: `],
      [await writeModule("export const plugin = 1;\n"), "demo", "error: invalid_plugin: "],
      [await writeModule('throw new Error("boom");\n'), "demo", "error: invalid_plugin: "],
      [await writeModule("export default {};\n"), "demo", "error: invalid: "],
      [await writeModule(`export default ${pluginSource("n", ["n.md"])};\n`), "nope", "error: memory_store_missing: "],
      [await writeModule(`export default ${pluginSource("n", ["n.md"], "other/notes")};\n`), "demo", "error: undeclared_directory: "],
    ];
    for (const [modulePath, memoryStore, prefix] of failureCases) {
      const output = await cli("render", memoryStore, target, "--plugin", modulePath);
      expect(output.exitCode).toBe(1);
      expect(output.stdout).toBe("");
      const expectedPrefix = prefix === "error: invalid_plugin: " ? `${prefix}${modulePath}: ` : prefix;
      expect(output.stderr).toStartWith(expectedPrefix);
      expect(await exists(target)).toBe(false);
    }
  });

  const renderUsageCases: string[][] = [
    ["render", "demo", "out"], ["render", "demo", "--plugin", "p.ts"], ["render", "demo", "out", "extra", "--plugin", "p.ts"],
    ["render", "demo", "out", "--plugin"], ["ls", "--plugin", "p.ts"], ["apply", "demo", "--plugin", "p.ts", "--ops", "[]"],
  ];
  test.each(renderUsageCases)("usage error %p", async (...argv) => {
    const emptyRoot = await mkdtemp(join(tmpdir(), "memory-store-empty-"));
    const output = await runCli(["--root", emptyRoot, ...argv]);
    expect(output.exitCode).toBe(2);
    expect(output.stdout).toBe("");
    expect(output.stderr.trimEnd().split("\n").at(-1)).toStartWith("memory-store: error: ");
    expect(await readdir(emptyRoot)).toEqual([]);
    await rm(emptyRoot, { recursive: true });
  });
});

describe("stale", () => {
  const LIBRARY_PATH = join(import.meta.dir, "..", "index.ts");
  let moduleDirectory: string;
  let moduleCount = 0;
  beforeEach(async () => {
    moduleDirectory = await mkdtemp(join(tmpdir(), "memory-store-plugins-"));
    await cli("create", "demo", "run");
  });
  afterEach(async () => {
    await rm(moduleDirectory, { recursive: true, force: true });
  });

  async function writeModule(plugin: string): Promise<string> {
    moduleCount += 1;
    const modulePath = join(moduleDirectory, `stale-plugin-${moduleCount}.ts`);
    const header = `import { line, record } from ${JSON.stringify(LIBRARY_PATH)};\n`;
    await Bun.write(modulePath, `${header}export default ${plugin};\n`);
    return modulePath;
  }

  const pluginSource = (isStale: string) => `{
    name: "notes",
    logs: { entries: { record: record("note", { describe: "a note", fields: { title: line() } }), path: "run/notes", schemas: {} } },
    render: () => ({}),
    ${isStale}
  }`;

  test("prints stale items as JSON lines", async () => {
    const withCheck = await writeModule(pluginSource('isStale: (item) => item.title.startsWith("old"),'));
    const withoutCheck = await writeModule(pluginSource(""));
    const { pluginLogs } = await import("../plugin/index.ts");
    const logs = await pluginLogs((await import(withCheck)).default, "demo", { root });
    const titles = ["old one", "fresh", "old two"];
    const ids: string[] = [];
    for (const title of titles) ids.push((await logs.entries!.add({ title }, "tester")).id);

    const output = await cli("stale", "demo", "--plugin", withCheck, "--plugin", withoutCheck);
    expect(output.exitCode).toBe(0);
    expect(output.stderr).toBe("");
    const entries = output.stdout.trimEnd().split("\n").map((line) => JSON.parse(line));
    expect(entries.map((entry) => [entry.plugin, entry.log, entry.item.id, entry.item.title])).toEqual([
      ["notes", "entries", ids[0], "old one"],
      ["notes", "entries", ids[2], "old two"],
    ]);

    expect(await cli("stale", "demo", "--plugin", withoutCheck)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  });

  test("failures", async () => {
    const valid = await writeModule(pluginSource(""));
    const missing = join(moduleDirectory, "missing.ts");
    const cases: [string[], number, string][] = [
      [["stale", "demo"], 2, "memory-store: error: "],
      [["stale", "--plugin", valid], 2, "memory-store: error: "],
      [["stale", "demo", "extra", "--plugin", valid], 2, "memory-store: error: "],
      [["stale", "demo", "--plugin", missing], 1, "error: invalid_plugin: "],
      [["stale", "nostore", "--plugin", valid], 1, "error: memory_store_missing: "],
    ];
    for (const [argv, exitCode, prefix] of cases) {
      const output = await cli(...argv);
      expect(output.exitCode).toBe(exitCode);
      expect(output.stdout).toBe("");
      expect(output.stderr.trimEnd().split("\n").at(exitCode === 2 ? -1 : 0)).toStartWith(prefix);
    }
  });
});
