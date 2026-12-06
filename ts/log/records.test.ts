import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile, appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Log, Role, fillPlaceholders, logDiffs, registerLog, StaleEdit, choice, line, lines as linesField, number, priority, record, schema, text, type Action } from "./index.ts";
import { MemoryStoreError } from "../util.ts";

const idea = record("idea", {
  describe: "An idea to build.",
  fields: { title: line({ describe: "short name" }), body: text(), rank: priority(), owner: line({ editable: false }), note: line(), size: number() },
});

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "records-"));
  file = join(dir, "ideas.jsonl");
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const newLog = (): Log<typeof idea.fields> => new Log(idea, file, { user: schema({ fields: [idea.fields.title, idea.fields.owner, idea.fields.body, idea.fields.size], ops: ["add", "edit", "remove", "purge", "list"] }) });
const lines = async (): Promise<Action[]> => (await readFile(file, "utf8")).trim().split("\n").map((entry) => JSON.parse(entry) as Action);
const cachePath = (): string => join(dir, "ideas.state.json");

test("a fresh Log replays add, edit and remove without the state cache", async () => {
  const log = newLog();
  const first = await log.add({ title: "a", size: 1 }, "user");
  const second = await log.add({ title: "b", size: 1 }, "user");
  const edited = await log.edit(first.id, { body: "new" }, "planner", first.seq);
  await log.remove(second.id, "user");
  await rm(cachePath(), { force: true });
  const state = await newLog().state();
  expect(state.map((item) => [item.id, item.body, item.seq, item.by])).toEqual([[first.id, "new", edited.seq, "planner"]]);
});

test("an edit line holds only the changed field", async () => {
  const log = newLog();
  const item = await log.add({ title: "a", body: "b", rank: 3, size: 1 }, "user");
  await log.edit(item.id, { body: "c" }, "user", item.seq);
  expect((await lines()).at(-1)).toMatchObject({ op: "edit", based_on_seq: item.seq, data: { body: "c" } });
  expect(Object.keys((await lines()).at(-1)?.data ?? {})).toEqual(["body"]);
  expect(await log.get(item.id)).toMatchObject({ title: "a", body: "c", rank: 3 });
});

test("an edit based on an older seq is refused with the changes since", async () => {
  const log = newLog();
  const item = await log.add({ title: "a", size: 1 }, "user");
  await newLog().edit(item.id, { body: "other" }, "planner", item.seq);
  const before = await lines();
  const refusal = await log.edit(item.id, { body: "mine" }, "user", item.seq).catch((error: unknown) => error);
  expect(refusal).toBeInstanceOf(StaleEdit);
  expect((refusal as StaleEdit).code).toBe("refused");
  expect((refusal as StaleEdit).actions).toEqual(before.filter((action) => action.id === item.id && action.seq > item.seq));
  expect(await lines()).toEqual(before);
});

test("remove keeps the item's lines, purge leaves no data of the item", async () => {
  const log = newLog();
  const removed = await log.add({ title: "kept-history", size: 1 }, "user");
  const purged = await log.add({ title: "secret-title", size: 1 }, "user");
  await log.edit(purged.id, { body: "secret-body" }, "user", purged.seq);
  await log.state();
  await log.remove(removed.id, "user");
  await log.purge(purged.id, "user");
  await log.state();
  const fileText = await readFile(file, "utf8");
  const cacheText = await readFile(cachePath(), "utf8");
  expect(fileText).toContain("kept-history");
  expect(fileText + cacheText).not.toMatch(/secret/);
  expect((await lines()).filter((action) => action.id === purged.id)).toEqual([{ seq: expect.any(Number), at: expect.any(String), by: "user", op: "purge", id: purged.id }]);
  const before = await lines();
  const next = await log.add({ title: "c", size: 1 }, "user");
  expect(next.seq).toBeGreaterThan(Math.max(...before.map((action) => action.seq)));
  expect(Number(next.id.split("-")[1])).toBeGreaterThan(Number(purged.id.split("-")[1]));
});

test("a read applies only the lines after the cache's seq", async () => {
  const log = newLog();
  const item = await log.add({ title: "a", size: 1 }, "user");
  await log.state();
  const cache = JSON.parse(await readFile(cachePath(), "utf8"));
  cache.items[0].title = "altered";
  await writeFile(cachePath(), JSON.stringify(cache));
  await newLog().add({ title: "b", size: 1 }, "user");
  const state = await log.state();
  expect(state.map((entry) => entry.title)).toEqual(["altered", "b"]);
  expect(state[0].id).toBe(item.id);
  expect(JSON.parse(await readFile(cachePath(), "utf8")).seq).toBe((await lines()).at(-1)?.seq);
});

test("a torn last line is skipped and the next add starts a new line", async () => {
  const log = newLog();
  await log.add({ title: "a", size: 1 }, "user");
  await appendFile(file, '{"seq":2,"at":"x","by":"u","op":"add","id":"idea-2","data":{"tit');
  expect((await log.state()).map((item) => item.title)).toEqual(["a"]);
  const added = await log.add({ title: "b", size: 1 }, "user");
  const complete = (await readFile(file, "utf8")).split("\n").filter((entry) => entry.endsWith("}"));
  expect(complete.map((entry) => JSON.parse(entry).id)).toEqual(["idea-1", added.id]);
  expect((await log.state()).map((item) => item.title)).toEqual(["a", "b"]);
});

test("concurrent adds get distinct seqs and ids", async () => {
  const log = newLog();
  await Promise.all(Array.from({ length: 50 }, (_, index) => log.add({ title: `t${index}`, size: 1 }, "user")));
  const written = await lines();
  expect(written.map((action) => action.seq).toSorted((a, b) => a - b)).toEqual(Array.from({ length: 50 }, (_, index) => index + 1));
  expect(new Set(written.map((action) => action.id)).size).toBe(50);
}, 30_000);

const tagged = record("tagged", {
  describe: "An item with a list and nullable fields.",
  fields: { tags: linesField(), owner: line({ nullable: true }), size: number({ nullable: true }), kind: choice(["a", "b"], { nullable: true }) },
});
const newTaggedLog = (): Log<typeof tagged.fields> =>
  new Log(tagged, file, { user: schema({ fields: [tagged.fields.tags, tagged.fields.size], ops: ["add"] }) });

test("lines() and nullable fields take their defaults, store valid values and refuse invalid ones", async () => {
  const cases: [Record<string, unknown>, Record<string, unknown> | "invalid"][] = [
    [{}, { tags: [], owner: null, size: null, kind: null }],
    [{ owner: null, size: null, kind: null }, { tags: [], owner: null, size: null, kind: null }],
    [{ tags: ["x", "y"], owner: "me", size: 2, kind: "b" }, { tags: ["x", "y"], owner: "me", size: 2, kind: "b" }],
    [{ tags: ["x\ny"] }, "invalid"],
    [{ tags: [1] }, "invalid"],
    [{ tags: null }, "invalid"],
    [{ kind: "c" }, "invalid"],
  ];
  const log = newTaggedLog();
  for (const [data, expected] of cases) {
    if (expected === "invalid") {
      await expect(log.add(data as never, "user")).rejects.toMatchObject({ code: "invalid" });
      continue;
    }
    const added = await log.add(data as never, "user");
    await rm(cachePath(), { force: true });
    expect(await newTaggedLog().get(added.id)).toMatchObject(expected);
  }
  const edited = await log.add({ size: 1 }, "user");
  await log.edit(edited.id, { size: null, tags: ["z"] }, "user", edited.seq);
  expect(await newTaggedLog().get(edited.id)).toMatchObject({ size: null, tags: ["z"] });
});

test("perform answers items for offered ops and refuses the rest without writing", async () => {
  const log = new Log(idea, file, { user: schema({ fields: [idea.fields.title, idea.fields.size], ops: ["add", "edit"] }) });
  const refusal = async (promise: Promise<unknown>): Promise<{ code?: string; message: string }> => promise.then(() => ({ message: "" }), (error) => error);

  const added = await log.perform("user", "add", { title: "a", size: 1 }, "user");
  expect(added).toMatchObject({ title: "a", size: 1, by: "user" });
  const edited = await log.perform("user", "edit", { id: added?.id, based_on_seq: added?.seq, size: 2 }, "planner");
  expect(edited).toMatchObject({ size: 2, by: "planner" });
  const linesBefore = (await lines()).length;

  expect((await refusal(log.perform("user", "remove", { id: added?.id }, "user"))).code).toBe("invalid");
  expect((await refusal(log.perform("user", "add", { title: "b", rank: 1 }, "user"))).code).toBe("invalid");
  const stale = await refusal(log.perform("user", "edit", { id: added?.id, based_on_seq: added?.seq, size: 3 }, "user"));
  expect(stale.code).toBe("refused");
  expect(stale.message).toContain(added?.id as string);
  expect(stale.message).toContain(log.schema("user").diff(await log.since(added?.seq as number)));
  expect(await lines()).toHaveLength(linesBefore);
});

test("Role.tool bundles the role's records into one tool that checks each call", async () => {
  const note = record("note", { describe: "A note.", fields: { title: line({ describe: "note name" }) } });
  const ideas = newLog();
  const notes = new Log(note, join(dir, "notes.jsonl"), { reader: schema({ fields: [note.fields.title], ops: ["list"] }) });
  await notes.add({ title: "seen" }, "user");
  const brainstorm = new Role("supervisor", [[ideas, "user"], [notes, "reader"]]).tool("brainstorm");
  expect(brainstorm.parameters.required).toEqual(["record", "op"]);
  expect(brainstorm.parameters.properties.record).toMatchObject({ enum: ["idea", "note"] });
  expect(brainstorm.parameters.properties.op).toMatchObject({ enum: ["add", "edit", "remove", "purge", "list"] });
  for (const named of ["idea", "note", "title", "body", "size"]) expect(brainstorm.description).toContain(named);

  const call = (params: Record<string, unknown>) => brainstorm.execute("call", params);
  const added = await call({ record: "idea", op: "add", data: { title: "a", size: 1 } });
  const [item] = await ideas.state();
  expect(added.isError).toBeUndefined();
  expect(added.content[0].text).toContain(item.id);
  expect(item.by).toBe("supervisor");
  const edited = await call({ record: "idea", op: "edit", id: item.id, based_on_seq: item.seq, data: { body: "new" } });
  expect(edited.content[0].text).toContain("new");
  expect((await ideas.get(item.id))).toMatchObject({ body: "new", by: "supervisor" });
  expect((await call({ record: "note", op: "list" })).content[0].text).toContain("seen");

  const before = await readFile(file, "utf8");
  const refusals: [Record<string, unknown>, string][] = [
    [{ record: "note", op: "add", data: { title: "x" } }, "add"],
    [{ record: "idea", op: "edit", id: item.id, data: { body: "x" } }, "based_on_seq"],
    [{ record: "idea", op: "remove" }, "id"],
    [{ record: "thought", op: "list" }, "thought"],
  ];
  for (const [params, named] of refusals) {
    const refused = await call(params);
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toContain(named);
  }
  expect(await readFile(file, "utf8")).toBe(before);
  expect((await notes.state()).length).toBe(1);
});

test("every write op stores its reason on its line; a non-string reason writes nothing", async () => {
  const log = newLog();
  const tool = new Role("user", [[log, "user"]]).tool("brainstorm");
  const call = (params: Record<string, unknown>) => tool.execute("call", { record: "idea", ...params });
  await call({ op: "add", data: { title: "a", size: 1 }, reason: "why add" });
  await call({ op: "add", data: { title: "b", size: 1 } });
  await call({ op: "edit", id: "idea-1", based_on_seq: 1, data: { body: "x" }, reason: "why edit" });
  await call({ op: "remove", id: "idea-1", reason: "why remove" });
  await call({ op: "purge", id: "idea-2", reason: "why purge" });
  const written = await log.since(0);
  expect(written.map((action) => [action.op, action.reason])).toEqual([["add", "why add"], ["edit", "why edit"], ["remove", "why remove"], ["purge", "why purge"]]);
  const unreasoned = await log.add({ title: "c", size: 1 }, "user");
  expect("reason" in (await log.since(unreasoned.seq - 1))[0]).toBe(false);
  expect(log.schema("user").diff(written)).toContain("why edit");
  const before = await log.since(0);
  const refused = await call({ op: "edit", id: unreasoned.id, based_on_seq: unreasoned.seq, data: { body: "y" }, reason: 7 });
  expect(refused.isError).toBe(true);
  expect(await log.since(0)).toEqual(before);
});

const placeholderRecord = record("placeholder-test", { describe: "A note.", fields: { title: line({ describe: "short name" }) } });
let placeholderFile = "";
registerLog(placeholderRecord, () => new Log(placeholderRecord, placeholderFile, { user: schema({ fields: [placeholderRecord.fields.title] }) }));
const placeholderLog = (): Log => {
  placeholderFile = join(dir, "placeholder.jsonl");
  return new Log(placeholderRecord, placeholderFile, { user: schema({ fields: [placeholderRecord.fields.title] }) });
};
const addNotes = async (log: Log, count: number): Promise<void> => {
  for (let index = 0; index < count; index++) await log.add({ title: `note ${index}` }, "user");
};

test("fillPlaceholders fills render and schema, empties diff and records the watch", async () => {
  const log = placeholderLog();
  await addNotes(log, 3);
  const filled = await fillPlaceholders("A {{placeholder-test.user}} B {{placeholder-test.user.schema}} C {{placeholder-test.user.diff}} D", "/repo");
  expect(filled.text).toBe(`A ${await log.render("user")} B ${log.describe("user")} C  D`);
  expect(filled.watch).toEqual({ repo: "/repo", diffs: [{ log: "placeholder-test", schema: "user" }], seen: { "placeholder-test": 3 } });
});

test("fillPlaceholders rejects an invalid placeholder naming it", async () => {
  placeholderLog();
  for (const written of ["{{nobody.user}}", "{{placeholder-test.nobody}}", "{{placeholder-test.user.other}}"]) {
    const failure = await fillPlaceholders(`x ${written} y`, "/repo").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(MemoryStoreError);
    expect((failure as Error).message).toContain(written);
  }
});

test("logDiffs answers the diff since the later of seenBefore and the render", async () => {
  const log = placeholderLog();
  await addNotes(log, 3);
  const watch = { repo: "/repo", diffs: [{ log: "placeholder-test", schema: "user" }], seen: { "placeholder-test": 1 } };
  const first = await logDiffs(watch, {});
  expect(first.text).toBe(`# placeholder-test\n${await log.diff("user", 1)}`);
  expect(first.logs["placeholder-test"]).toEqual({ from_seq: 1, to_seq: 3 });
  const second = await logDiffs(watch, { "placeholder-test": 2 });
  expect(second.text).toBe(`# placeholder-test\n${await log.diff("user", 2)}`);
  expect(second.logs["placeholder-test"]).toEqual({ from_seq: 2, to_seq: 3 });
  expect(await logDiffs(watch, { "placeholder-test": 3 })).toEqual({ text: "", logs: { "placeholder-test": { from_seq: 3, to_seq: 3 } } });
});
