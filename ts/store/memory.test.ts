import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStoreError } from "../util.ts";
import { activeFacts, dumpJson, dumpMemory, loadMemory, type MemoryFile, newId, readStrictUtf8, timestamp } from "./memory.ts";

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "memory-test-"));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

const PYTHON_DUMP = `{
  "description": "Auth",
  "facts": [
    {
      "id": "abc",
      "text": "Ä — 😀 \\"q\\"",
      "created": null,
      "updated": "2026-01-02T03:04:05Z",
      "retired": null,
      "superseded_by": null,
      "alpha": null,
      "note": "n"
    }
  ],
  "zeta": 1
}
`;

function unorderedMemory(): MemoryFile {
  return {
    zeta: 1,
    facts: [{ text: 'Ä — 😀 "q"', id: "abc", note: "n", updated: "2026-01-02T03:04:05Z", alpha: null }],
    description: "Auth",
  };
}

async function expectCorrupt(promise: Promise<unknown>): Promise<void> {
  const error = await promise.then(() => null, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(MemoryStoreError);
  expect((error as MemoryStoreError).code).toBe("corrupt");
}

test("dumpMemory writes Python's key order and text without mutating", () => {
  const memory = unorderedMemory();
  const empty: MemoryFile = { facts: [] };
  expect(dumpMemory(memory)).toBe(PYTHON_DUMP);
  expect(dumpMemory(empty)).toBe('{\n  "description": "",\n  "facts": []\n}\n');
  expect(memory).toEqual(unorderedMemory());
  expect(Object.keys(memory)).toEqual(["zeta", "facts", "description"]);
  expect(Object.keys(memory.facts[0]!)).toEqual(["text", "id", "note", "updated", "alpha"]);
  expect(empty).toEqual({ facts: [] });
});

test("loadMemory round-trips a Python file and returns null when missing", async () => {
  const file = join(directory, "m.json");
  await writeFile(file, PYTHON_DUMP);
  const plainFile = join(directory, "plain");
  await writeFile(plainFile, "x");
  const memory = await loadMemory(file);
  expect(dumpMemory(memory!)).toBe(PYTHON_DUMP);
  expect(await loadMemory(join(directory, "absent.json"))).toBeNull();
  expect(await loadMemory(directory)).toBeNull();
  expect(await loadMemory(join(plainFile, "below.json"))).toBeNull();
});

describe("loadMemory refuses corrupt files", () => {
  const fact = (extra: object) => JSON.stringify({ facts: [{ id: "a", text: "t", ...extra }] });
  const cases: [string, string | Uint8Array][] = [
    ["invalid json", "{not json"],
    ["byte 0xff", new Uint8Array([0xff])],
    ["0xff inside a string", Buffer.concat([Buffer.from('{"facts":[{"id":"a","text":"'), Buffer.from([0xff]), Buffer.from('"}]}')])],
    ["array", "[]"],
    ["no facts", '{"description":"d"}'],
    ["facts object", '{"facts":{}}'],
    ["description null", '{"description":null,"facts":[]}'],
    ["description number", '{"description":5,"facts":[]}'],
    ["fact string", '{"facts":["x"]}'],
    ["fact without id", '{"facts":[{"text":"t"}]}'],
    ["numeric text", '{"facts":[{"id":"a","text":5}]}'],
    ["updated number", fact({ updated: 5 })],
    ["retired number", fact({ retired: 5 })],
    ["duplicate id", '{"facts":[{"id":"a","text":"t"},{"id":"a","text":"u"}]}'],
  ];
  test.each(cases)("%s", async (_name, content) => {
    const file = join(directory, "m.json");
    await writeFile(file, content);
    await expectCorrupt(loadMemory(file));
  });
});

test("readStrictUtf8 keeps BOM and CRLF, refuses invalid bytes, rethrows ENOENT", async () => {
  const valid = join(directory, "valid.md");
  const invalid = join(directory, "invalid.md");
  await writeFile(valid, "\uFEFFa\r\nb");
  await writeFile(invalid, new Uint8Array([0x61, 0xff]));
  expect(await readStrictUtf8(valid)).toBe("\uFEFFa\r\nb");
  await expectCorrupt(readStrictUtf8(invalid));
  const missing = await readStrictUtf8(join(directory, "absent")).catch((error: NodeJS.ErrnoException) => error);
  expect((missing as NodeJS.ErrnoException).code).toBe("ENOENT");
});

test("activeFacts drops retired, newest first, ties later first, missing updated last", () => {
  const [t1, t2] = ["2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z"];
  const memory: MemoryFile = {
    facts: [
      { id: "a", text: "", updated: t1 },
      { id: "b", text: "", updated: t2, retired: t2 },
      { id: "c", text: "", updated: t2 },
      { id: "d", text: "", updated: t2 },
      { id: "e", text: "" },
    ],
  };
  expect(activeFacts(memory).map((fact) => fact.id)).toEqual(["d", "c", "a", "e"]);
});

describe("newId", () => {
  const facts = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `f${index}` }));

  test("draws again while the candidate is taken", () => {
    const candidates = ["abc", "abc", "new"];
    let draws = 0;
    const scripted = () => candidates[draws++]!;
    expect(newId([{ id: "abc" }], scripted)).toBe("new");
    expect(draws).toBe(3);
  });

  test.each([
    [2000, 3],
    [2001, 4],
    [36 ** 4 / 2 + 1, 5],
  ])("%d facts ask for length %d", (count, expectedLength) => {
    const lengths: number[] = [];
    const recording = (length: number) => {
      lengths.push(length);
      return "z".repeat(length);
    };
    expect(newId(facts(count), recording)).toBe("z".repeat(expectedLength));
    expect(lengths).toEqual([expectedLength]);
  });

  test("default generator draws three alphabet characters", () => {
    expect(newId([])).toMatch(/^[0-9a-z]{3}$/);
  });
});

test("timestamp and dumpJson", () => {
  expect(timestamp(new Date(1700000000999))).toBe("2023-11-14T22:13:20Z");
  expect(timestamp()).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  expect(dumpJson({ directories: [] })).toBe('{\n  "directories": []\n}\n');
});
