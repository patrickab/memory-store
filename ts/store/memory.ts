/** The memory file on disk.
 *
 * Provides strict reading, the stable dump, active facts, ids and timestamps; knows nothing of stores, roots or locks.
 */
import { randomInt } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { MemoryStoreError } from "../util.ts";

const ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
const SHORT_ID_MAX_FACTS = 2000;
export const FACT_KEYS = ["id", "text", "created", "updated"] as const;
/** Keys of files written before retire deleted facts; dropped on the next write. */
const LEGACY_FACT_KEYS: readonly string[] = ["retired", "superseded_by"];
const MISSING_FILE_CODES = new Set(["ENOENT", "EISDIR", "ENOTDIR"]);

export interface MemoryFact {
  id: string;
  text: string;
  created?: string | null;
  updated?: string | null;
  /** Set only in files written before retire deleted facts: such a fact is ignored. */
  retired?: string | null;
  [extra: string]: unknown;
}

/** A memory file as parsed: further top-level keys of other tools are kept. */
export interface MemoryFile {
  description?: string;
  facts: MemoryFact[];
  [extra: string]: unknown;
}

/** UTC `YYYY-MM-DDTHH:MM:SSZ` of `date` (default now), fractions cut off. */
export function timestamp(date: Date = new Date()): string {
  return date.toISOString().slice(0, 19) + "Z";
}

/** The file's text decoded as strict UTF-8, BOM kept; file-system errors are thrown as they are. */
export async function readStrictUtf8(file: string): Promise<string> {
  const bytes = await readFile(file);
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch (error) {
    throw new MemoryStoreError("corrupt", `${basename(file)}: invalid UTF-8: ${(error as Error).message}`);
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringOrNull(value: unknown): boolean {
  return value === undefined || value === null || typeof value === "string";
}

function isMissingFileError(error: unknown): boolean {
  return MISSING_FILE_CODES.has((error as NodeJS.ErrnoException)?.code ?? "");
}

async function readMemoryText(file: string): Promise<string | null> {
  try {
    return await readStrictUtf8(file);
  } catch (error) {
    if (isMissingFileError(error)) return null;
    throw error;
  }
}

/** The parsed, checked memory; null when the file is missing; throws corrupt on an invalid file. */
export async function loadMemory(file: string): Promise<MemoryFile | null> {
  const text = await readMemoryText(file);
  if (text === null) return null;
  const name = basename(file);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new MemoryStoreError("corrupt", `${name}: invalid JSON: ${(error as Error).message}`);
  }
  const facts = isPlainObject(data) ? data.facts : undefined;
  const description = isPlainObject(data) ? ("description" in data ? data.description : "") : undefined;
  if (!Array.isArray(facts) || typeof description !== "string") {
    throw new MemoryStoreError("corrupt", `${name}: expected an object with a string description and a facts list`);
  }
  const seen = new Set<string>();
  for (const fact of facts) {
    if (!isPlainObject(fact) || typeof fact.id !== "string" || typeof fact.text !== "string") {
      throw new MemoryStoreError("corrupt", `${name}: every fact needs a string id and text`);
    }
    if (!isStringOrNull(fact.updated) || !isStringOrNull(fact.retired)) {
      throw new MemoryStoreError("corrupt", `${name}: updated and retired must be strings or null`);
    }
    if (seen.has(fact.id)) throw new MemoryStoreError("corrupt", `${name}: duplicate id ${fact.id}`);
    seen.add(fact.id);
  }
  return data as MemoryFile;
}

/** `JSON.stringify(data, null, 2) + "\n"`. */
export function dumpJson(data: unknown): string {
  return JSON.stringify(data, null, 2) + "\n";
}

/** A new object with `keys` first (missing ones null), then the other keys sorted. */
function ordered(item: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of keys) result[key] = item[key] ?? null;
  const otherKeys = Object.keys(item).filter((key) => !keys.includes(key)).sort();
  for (const key of otherKeys) result[key] = item[key];
  return result;
}

/** The file text of a memory in the stable key order of contract ts-store, fact `files`. */
export function dumpMemory(memory: MemoryFile): string {
  const facts = memory.facts.map((fact) => ordered(fact, FACT_KEYS));
  const withDefaults = { ...memory, description: memory.description ?? "", facts };
  return dumpJson(ordered(withDefaults, ["description", "facts"]));
}

/** The facts without a truthy `retired`, newest `updated` first; ties keep the later fact first. */
export function activeFacts(memory: MemoryFile): MemoryFact[] {
  const active = [...memory.facts].reverse().filter((fact) => !fact.retired);
  const updatedOf = (fact: MemoryFact): string => fact.updated || "";
  return active.sort((left, right) => {
    const [a, b] = [updatedOf(left), updatedOf(right)];
    return a === b ? 0 : a < b ? 1 : -1;
  });
}

/** `memory` with only its live facts, without the legacy keys: the form a write leaves. */
export function withoutRetired(memory: MemoryFile): MemoryFile {
  const liveFacts = memory.facts.filter((fact) => !fact.retired);
  const isCurrentKey = ([key]: [string, unknown]): boolean => !LEGACY_FACT_KEYS.includes(key);
  const facts = liveFacts.map((fact) => Object.fromEntries(Object.entries(fact).filter(isCurrentKey)) as MemoryFact);
  return { ...memory, facts };
}

function randomAlphabetId(length: number): string {
  return Array.from({ length }, () => ID_ALPHABET[randomInt(ID_ALPHABET.length)]).join("");
}

/** A fresh id, unique against `facts`; `randomId(length)` draws one candidate. */
export function newId(facts: readonly { id: string }[], randomId: (length: number) => string = randomAlphabetId): string {
  const taken = new Set(facts.map((fact) => fact.id));
  let length = facts.length <= SHORT_ID_MAX_FACTS ? 3 : 4;
  while (ID_ALPHABET.length ** length < 2 * facts.length) length += 1;
  for (;;) {
    const candidate = randomId(length);
    if (!taken.has(candidate)) return candidate;
  }
}
