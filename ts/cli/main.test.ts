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
    ["ls", "--brainstorm"], ["read", "--brainstorm", "demo", "x"], ["apply", "demo", "--brainstorm", "--ops", "[]"],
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
    expect(first).toMatch(/^failed null null: [a-z_]+: /);
    expect(second).toMatch(/^failed add null: [a-z_]+: /);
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

  test("create --brainstorm shows the mark, ls of the root names it", async () => {
    expect(await cli("create", "--brainstorm", "review", "run")).toEqual({
      exitCode: 0, stdout: "memory_store review · directories: run · brainstorm\n", stderr: "",
    });
    expect((await cli("ls")).stdout).toBe("memory_stores: demo, review\nbrainstorms: review\n");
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
