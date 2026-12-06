/** Shared helpers of the library: the one error class, tolerant JSON-lines parsing and atomic file writes. */
import { chmod, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** Store codes (Python MemoryStoreError), log codes (the factory's FactoryError) and the codes of both. */
export type ErrorCode =
  | "invalid_path" | "memory_store_missing" | "undeclared_directory" | "corrupt" | "invalid_op" | "retired"
  | "invalid" | "refused" | "failed"
  | "not_found" | "busy";

/** The library's only error: one sentence with a code. */
export class MemoryStoreError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "MemoryStoreError";
    this.code = code;
  }
}

/** Whether `error` is the `busy` MemoryStoreError: another holds the lock. */
export function isBusy(error: unknown): boolean {
  return error instanceof MemoryStoreError && error.code === "busy";
}

/** `promise`'s value, `missing` when it rejects with ENOENT; every other error is rethrown. */
export function ifMissing<T, M>(promise: Promise<T>, missing: M): Promise<T | M> {
  return promise.catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return missing;
    throw error;
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The JSON objects of `text`, one per line; blank, torn and non-object lines are skipped. */
export function jsonLines<T = Record<string, unknown>>(text: string): T[] {
  return text.split("\n").flatMap((line) => {
    try {
      const value: unknown = JSON.parse(line);
      return isRecord(value) ? [value as T] : [];
    } catch {
      return [];
    }
  });
}

/** Writes `text` to `path` through a temp file and a rename; `mode` sets the exact permission bits. */
export async function writeAtomic(path: string, text: string, mode?: number): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temp, text, { encoding: "utf8", mode });
    if (mode !== undefined) await chmod(temp, mode);
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}
