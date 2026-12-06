#!/usr/bin/env bun
/** The memory-store command (port of src/memory_store/cli.py): parses argv, makes one store call, renders its result. */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { renderMemoryStore, staleItems, type Plugin } from "../plugin/index.ts";
import {
  applyMemoryOps, createMemoryStore, listMemories, readMemories, renderList, type MemoryOpResult,
} from "../store/index.ts";
import { MemoryStoreError } from "../util.ts";

/** What one invocation prints and returns. */
export interface CliOutput { exitCode: number; stdout: string; stderr: string }

const USAGE = `usage:
  memory-store [--root <dir>] create <memory_store> [<dir>...]
  memory-store [--root <dir>] ls [<memory_store> [<path>]]
  memory-store [--root <dir>] read [--no-ids] <memory_store> <path>...
  memory-store [--root <dir>] apply <memory_store> [--ops <json>]
  memory-store [--root <dir>] render <memory_store> <dir> --plugin <module>...
  memory-store [--root <dir>] stale <memory_store> --plugin <module>...
  memory-store -h | --help

File-based memory for agents.
  --root <dir>   root directory (default: MEMORY_STORE_ROOT or ~/.pi/memory_store)
  --no-ids       read: omit fact ids
  --ops <json>   apply: the JSON list of ops (default: stdin)
  --plugin <module>  render, stale: a plugin module file, repeatable
`;

const OPTIONS = {
  root: { type: "string" },
  "no-ids": { type: "boolean" },
  ops: { type: "string" },
  plugin: { type: "string", multiple: true },
  help: { type: "boolean", short: "h" },
} as const;

type Values = { root?: string; "no-ids"?: boolean; ops?: string; plugin?: string[] };

/** The thrown usage error: exit 2 with the usage text. */
class UsageError extends Error {}

interface Command {
  minArgs: number;
  maxArgs: number;
  options: (keyof Values)[];
  run: (args: string[], values: Values, readStdin: () => Promise<string>) => Promise<CliOutput>;
}

function success(stdout: string): CliOutput {
  return { exitCode: 0, stdout, stderr: "" };
}

function failure(stderr: string, stdout = ""): CliOutput {
  return { exitCode: 1, stdout, stderr };
}

/** One line per op result: `ok <op> <path> [id]` or `failed <op> <path>: <code>: <message>`. */
function renderResults(results: readonly MemoryOpResult[]): string {
  if (results.length === 0) return "(no ops)\n";
  const pythonStr = (value: unknown): string => (value === null || value === undefined ? "None" : String(value));
  const lines = results.map((result) => {
    if (!result.ok) {
      return `failed ${pythonStr(result.op)} ${pythonStr(result.path)}: ${result.error}: ${result.message}`;
    }
    const newId = result.id ? ` ${result.id}` : "";
    return `ok ${result.op} ${result.path}${newId}`;
  });
  return lines.join("\n") + "\n";
}

async function apply(args: string[], values: Values, readStdin: () => Promise<string>): Promise<CliOutput> {
  const opsText = values.ops ?? (await readStdin());
  let ops: unknown;
  try {
    ops = JSON.parse(opsText);
  } catch (error) {
    return failure(`error: invalid_json: ${(error as Error).message}\n`);
  }
  if (!Array.isArray(ops)) return failure("error: invalid_json: ops must be a JSON list\n");
  const results = await applyMemoryOps(args[0]!, ops, { root: values.root });
  const stdout = renderResults(results);
  const failedCount = results.filter((result) => !result.ok).length;
  if (failedCount > 0) return failure(`error: ${failedCount} of ${results.length} ops failed\n`, stdout);
  return success(stdout);
}

/** A plugin module that cannot be loaded: printed as `invalid_plugin`. */
class PluginLoadError extends Error {}

/** The plugins of the module file `modulePath`: its default export, one plugin or a list. */
async function loadPlugins(modulePath: string): Promise<Plugin[]> {
  let module: { default?: unknown };
  try {
    module = await import(pathToFileURL(resolve(modulePath)).href);
  } catch (error) {
    throw new PluginLoadError(`${modulePath}: ${(error as Error).message}`);
  }
  if (module.default === undefined) throw new PluginLoadError(`${modulePath}: no default export`);
  return [module.default].flat() as Plugin[];
}

/** The plugins of all `--plugin` modules; a missing option is a usage error, a bad module an `invalid_plugin` failure. */
async function loadPluginsOf(command: string, values: Values): Promise<Plugin[] | CliOutput> {
  if (!values.plugin) throw new UsageError(`${command} needs at least one --plugin`);
  const plugins: Plugin[] = [];
  try {
    for (const modulePath of values.plugin) plugins.push(...(await loadPlugins(modulePath)));
  } catch (error) {
    if (error instanceof PluginLoadError) return failure(`error: invalid_plugin: ${error.message}\n`);
    throw error;
  }
  return plugins;
}

async function stale([memoryStore]: string[], values: Values): Promise<CliOutput> {
  const plugins = await loadPluginsOf("stale", values);
  if (!Array.isArray(plugins)) return plugins;
  const staleEntries = await staleItems(memoryStore!, plugins, { root: values.root });
  return success(staleEntries.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
}

async function render([memoryStore, targetDir]: string[], values: Values): Promise<CliOutput> {
  const plugins = await loadPluginsOf("render", values);
  if (!Array.isArray(plugins)) return plugins;
  const rendered = await renderMemoryStore(memoryStore!, targetDir!, plugins, { root: values.root });
  const lines = [
    ...rendered.written.map((path) => [path, `written ${path}`]),
    ...rendered.unchanged.map((path) => [path, `unchanged ${path}`]),
  ];
  if (lines.length === 0) return success("(no files)\n");
  lines.sort(([first], [second]) => (first! < second! ? -1 : 1));
  return success(lines.map(([, text]) => `${text}\n`).join(""));
}

const COMMANDS: Record<string, Command> = {
  create: {
    minArgs: 1, maxArgs: Infinity, options: [],
    run: async ([memoryStore, ...directories], { root }) => {
      const created = await createMemoryStore(memoryStore!, directories, { root });
      const declared = created.directories.join(", ") || "(none)";
      return success(`memory_store ${created.memoryStore} · directories: ${declared}\n`);
    },
  },
  ls: {
    minArgs: 0, maxArgs: 2, options: [],
    run: async ([memoryStore = "", path = ""], { root }) => success(renderList(await listMemories(memoryStore, path, { root }))),
  },
  read: {
    minArgs: 2, maxArgs: Infinity, options: ["no-ids"],
    run: async ([memoryStore, ...paths], values) =>
      success(await readMemories(memoryStore!, paths, { root: values.root, ids: !values["no-ids"] })),
  },
  apply: { minArgs: 1, maxArgs: 1, options: ["ops"], run: apply },
  render: { minArgs: 2, maxArgs: 2, options: ["plugin"], run: render },
  stale: { minArgs: 1, maxArgs: 1, options: ["plugin"], run: stale },
};

function parse(argv: readonly string[]): { command: Command; args: string[]; values: Values } {
  let parsed;
  try {
    parsed = parseArgs({ args: [...argv], options: OPTIONS, strict: true, allowPositionals: true });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  const [name, ...args] = parsed.positionals;
  if (name === undefined) throw new UsageError("a command is required");
  const command = COMMANDS[name];
  if (!command) throw new UsageError(`unknown command '${name}'`);
  const values: Values = parsed.values;
  for (const option of ["no-ids", "ops", "plugin"] as const) {
    const isForeignOption = values[option] !== undefined && !command.options.includes(option);
    if (isForeignOption) throw new UsageError(`${name} does not take --${option}`);
  }
  if (args.length < command.minArgs) throw new UsageError(`${name}: missing arguments`);
  if (args.length > command.maxArgs) throw new UsageError(`${name}: too many arguments`);
  return { command, args, values };
}

/** One invocation: `argv` without runtime and script; `readStdin` is called only by `apply` without `--ops`. */
export async function runCli(
  argv: readonly string[],
  readStdin: () => Promise<string> = () => Bun.stdin.text(),
): Promise<CliOutput> {
  if (argv.includes("-h") || argv.includes("--help")) return success(USAGE);
  try {
    const { command, args, values } = parse(argv);
    return await command.run(args, values, readStdin);
  } catch (error) {
    if (error instanceof UsageError) {
      return { exitCode: 2, stdout: "", stderr: `${USAGE}memory-store: error: ${error.message}\n` };
    }
    if (error instanceof MemoryStoreError) return failure(`error: ${error.code}: ${error.message}\n`);
    throw error;
  }
}

if (import.meta.main) {
  const output = await runCli(process.argv.slice(2));
  process.stdout.write(output.stdout);
  process.stderr.write(output.stderr);
  process.exitCode = output.exitCode;
}
