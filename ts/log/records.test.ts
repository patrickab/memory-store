import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile, appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemoryStore, listMemories } from "../store/index.ts";
import type { ErrorCode, MemoryStoreError } from "../util.ts";
import { Log, Role, StaleEdit, boolean, choice, json, line, lines as linesField, number, priority, record, schema, text, type Action, type Change, type Fold, type Item, type LogView } from "./index.ts";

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

test("a fresh Log replays add, edit and remove from the .jsonl", async () => {
  const log = newLog();
  const first = await log.add({ title: "a", size: 1 }, "user");
  const second = await log.add({ title: "b", size: 1 }, "user");
  const edited = await log.edit(first.id, { body: "new" }, "planner", first.seq);
  await log.remove(second.id, "user");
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
  await log.remove(removed.id, "user");
  await log.purge(purged.id, "user");
  const fileText = await readFile(file, "utf8");
  expect(fileText).toContain("kept-history");
  expect(fileText).not.toMatch(/secret/);
  expect((await lines()).filter((action) => action.id === purged.id)).toEqual([{ seq: expect.any(Number), at: expect.any(String), by: "user", op: "purge", id: purged.id }]);
  const before = await lines();
  const next = await log.add({ title: "c", size: 1 }, "user");
  expect(next.seq).toBeGreaterThan(Math.max(...before.map((action) => action.seq)));
  expect(Number(next.id.split("-")[1])).toBeGreaterThan(Number(purged.id.split("-")[1]));
});

test("a leftover .state.json is ignored and none is written", async () => {
  const log = newLog();
  const item = await log.add({ title: "a", size: 1 }, "user");
  await writeFile(cachePath(), JSON.stringify({ seq: 1, items: [{ ...item, title: "altered" }] }));
  await newLog().add({ title: "b", size: 1 }, "user");
  expect((await log.state()).map((entry) => entry.title)).toEqual(["a", "b"]);
  await rm(cachePath());
  await log.state();
  expect(await Bun.file(cachePath()).exists()).toBe(false);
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

type IdeaSummary = { counts: Partial<Record<Action["op"], number>>; titles: Record<string, string> };
const summaryStep = (summary: IdeaSummary, action: Action): IdeaSummary => {
  const counts = { ...summary.counts, [action.op]: (summary.counts[action.op] ?? 0) + 1 };
  const titles = { ...summary.titles };
  const id = action.id as string;
  const title = action.data?.title as string | undefined;
  if ((action.op === "add" || action.op === "edit") && title !== undefined) titles[id] = title;
  if (action.op === "remove" || action.op === "purge") delete titles[id];
  return { counts, titles };
};
const summaryFold: Fold<IdeaSummary> = { version: "summary-1", initial: { counts: {}, titles: {} }, step: summaryStep };
const throwingFold: Fold<IdeaSummary> = { ...summaryFold, step: () => { throw new Error("step failed"); } };
const schemas = () => ({ user: schema({ fields: [idea.fields.title, idea.fields.owner, idea.fields.body, idea.fields.size], ops: ["add", "edit", "remove", "purge", "list"] }) });
const newFoldedLog = (fold: Fold<IdeaSummary> = summaryFold, path = file): Log<typeof idea.fields, IdeaSummary> => new Log(idea, path, schemas(), { fold });
const foldPath = (): string => join(dir, "ideas.fold");
/** The fold of every line of the log file, at the log's last seq. */
const fullFold = async (): Promise<{ seq: number; state: IdeaSummary }> => {
  const written = await lines();
  return { seq: written.at(-1)?.seq ?? 0, state: written.reduce(summaryStep, summaryFold.initial) };
};

test("folded() equals the fold over every line after each write op and holds no trace of a purged item", async () => {
  const log = newFoldedLog();
  expect(await log.folded()).toEqual({ seq: 0, state: summaryFold.initial });
  const kept = await log.add({ title: "kept", size: 1 }, "user");
  const purged = await log.add({ title: "secret", size: 1 }, "user");
  await log.edit(kept.id, { title: "renamed" }, "user", kept.seq);
  await log.event({ note: "x" }, "user");
  const removed = await log.add({ title: "gone", size: 1 }, "user");
  await log.remove(removed.id, "user");
  expect(await log.folded()).toEqual(await fullFold());
  await log.purge(purged.id, "user");
  const afterPurge = await log.folded();
  expect(afterPurge).toEqual(await fullFold());
  expect(afterPurge.state.titles).toEqual({ [kept.id]: "renamed" });
  expect(JSON.stringify(afterPurge)).not.toContain("secret");
  expect(await readFile(foldPath(), "utf8")).not.toContain("secret");
});

test("a current kept state is returned without replay; a deleted, corrupt, foreign or behind one is rebuilt", async () => {
  const log = newFoldedLog();
  await log.add({ title: "a", size: 1 }, "user");
  await log.add({ title: "b", size: 1 }, "user");
  const full = await fullFold();
  expect(await newFoldedLog(throwingFold).folded()).toEqual(full);

  const breakKeptState = [
    () => rm(foldPath()),
    () => writeFile(foldPath(), "{not json"),
    () => writeFile(foldPath(), JSON.stringify({ version: "summary-0", seq: full.seq, state: { counts: {}, titles: {} } })),
  ];
  for (const breakIt of breakKeptState) {
    await breakIt();
    expect(await newFoldedLog().folded()).toEqual(full);
    expect(await newFoldedLog(throwingFold).folded()).toEqual(full);
  }

  await newLog().add({ title: "unfolded", size: 1 }, "user");
  const behind = await fullFold();
  expect(behind.seq).toBe(full.seq + 1);
  expect(await log.folded()).toEqual(behind);
  await newLog().add({ title: "unfolded-2", size: 1 }, "user");
  await log.add({ title: "c", size: 1 }, "user");
  expect(await newFoldedLog(throwingFold).folded()).toEqual(await fullFold());
});

test("a throwing step fails every write op and leaves the log unchanged; a Log without fold has no folded() and no .fold", async () => {
  const plain = newLog();
  const item = await plain.add({ title: "a", size: 1 }, "user");
  expect(await Bun.file(foldPath()).exists()).toBe(false);
  expect(await plain.folded().catch((error: MemoryStoreError) => error.code)).toBe("invalid");
  await plain.state();
  expect(await Bun.file(foldPath()).exists()).toBe(false);

  const failing = newFoldedLog(throwingFold);
  const before = await readFile(file, "utf8");
  const writes = [
    () => failing.add({ title: "b", size: 1 }, "user"),
    () => failing.edit(item.id, { title: "c" }, "user", item.seq),
    () => failing.remove(item.id, "user"),
    () => failing.event({ note: "x" }, "user"),
    () => failing.purge(item.id, "user"),
  ];
  for (const write of writes) {
    await expect(write()).rejects.toThrow("step failed");
    expect(await readFile(file, "utf8")).toBe(before);
  }
});

test("concurrent adds with a fold end at the full fold; a folded log in a memory_store directory lists nothing", async () => {
  const log = newFoldedLog();
  await Promise.all(Array.from({ length: 30 }, (_, index) => log.add({ title: `t${index}`, size: 1 }, "user")));
  const full = await fullFold();
  expect(full.seq).toBe(30);
  expect(await newFoldedLog(throwingFold).folded()).toEqual(full);

  const root = join(dir, "root");
  await createMemoryStore("proj", ["run"], { root });
  const storeLog = newFoldedLog(summaryFold, join(root, "proj", "run", "plan.jsonl"));
  await storeLog.add({ title: "a", size: 1 }, "user");
  expect((await storeLog.folded()).seq).toBe(1);
  expect(await Bun.file(join(root, "proj", "run", "plan.fold")).exists()).toBe(true);
  const listing = await listMemories("proj", "run", { root });
  expect([listing.memories, listing.documents]).toEqual([[], []]);
}, 30_000);

type Plan = { steps: { name: string; done: boolean }[]; owner: string | null };
const decided = record("decided", {
  describe: "An item with boolean and json fields.",
  fields: { done: boolean(), plan: json<Plan>(), draft: json<Plan>({ nullable: true }), meta: json({ initial: { tags: [] } }) },
});
const decidedLog = (): Log<typeof decided.fields> =>
  new Log(decided, file, { user: schema({ fields: [decided.fields.done, decided.fields.plan, decided.fields.draft], ops: ["add", "edit", "list"] }) });
const plan: Plan = { steps: [{ name: "a", done: false }], owner: null };

type IsExact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const assertType = <Condition extends true>(): Condition | undefined => undefined;
assertType<IsExact<Item<typeof decided.fields>["plan"], Plan>>();
assertType<IsExact<Item<typeof decided.fields>["draft"], Plan | null>>();
assertType<IsExact<Item<typeof decided.fields>["done"], boolean>>();

test("boolean accepts only true and false and defaults to false on add", async () => {
  const log = decidedLog();
  expect(await log.add({ plan }, "user")).toMatchObject({ done: false });
  expect(await log.add({ plan, done: true }, "user")).toMatchObject({ done: true });
  for (const done of ["yes", 0, 1, null]) await expect(log.add({ plan, done } as never, "user")).rejects.toMatchObject({ code: "invalid", message: expect.stringContaining("done") });
});

test("json accepts JSON values and refuses values a JSON round trip changes", async () => {
  const log = decidedLog();
  for (const value of [plan, [1, "two", [null, { deep: { deeper: [true] } }]], null, "text", 0, false]) {
    const added = await log.add({ plan: value as Plan }, "user");
    expect((await decidedLog().get(added.id))?.plan).toEqual(value as Plan);
  }
  for (const value of [undefined, Number.NaN, () => 1, new Date(), { nested: undefined }, [Number.POSITIVE_INFINITY]]) {
    await expect(log.add({ plan: value as never }, "user")).rejects.toMatchObject({ code: "invalid", message: expect.stringContaining("plan") });
  }
  const item = await log.add({ plan }, "user");
  await expect(log.edit(item.id, { plan: new Date() as never }, "user", item.seq)).rejects.toMatchObject({ code: "invalid", message: expect.stringContaining("plan") });
});

test("a missing json field is refused on add unless it has an initial or is nullable", async () => {
  const log = decidedLog();
  await expect(log.add({}, "user")).rejects.toMatchObject({ code: "invalid", message: expect.stringContaining("plan") });
  expect(await log.add({ plan }, "user")).toMatchObject({ draft: null, meta: { tags: [] } });
});

test("the .jsonl line holds the json value itself, not a string", async () => {
  await decidedLog().add({ plan, done: true }, "user");
  expect((await lines()).at(-1)?.data).toEqual({ plan, done: true, draft: null, meta: { tags: [] } });
});

test("a schema renders and diffs boolean as true/false and json as one-line JSON", async () => {
  const log = decidedLog();
  const item = await log.add({ done: true, plan }, "user");
  await log.edit(item.id, { done: false, draft: plan }, "user", item.seq);
  const planText = JSON.stringify(plan);
  expect(await log.render("user")).toBe(`## ${item.id} (seq 2)\n- done: false\n- plan: ${planText}\n- draft: ${planText}`);
  expect(await log.diff("user", 0)).toBe(`seq 1 add ${item.id} by user: done: true; plan: ${planText}; draft: null\nseq 2 edit ${item.id} by user: done: false; draft: ${planText}`);
});

test("appendWith hands decide the live items, last seq and fold state, once per call", async () => {
  const views: LogView<typeof idea.fields, IdeaSummary>[] = [];
  const captureView = (view: LogView<typeof idea.fields, IdeaSummary>) => {
    views.push(view);
    return null;
  };
  await newFoldedLog().appendWith(captureView, "user");
  expect(views).toEqual([{ items: [], seq: 0, fold: summaryFold.initial }]);

  const log = newFoldedLog();
  const first = await log.add({ title: "a", size: 1 }, "user");
  await log.add({ title: "b", size: 1 }, "user");
  await log.remove(first.id, "user");
  await log.appendWith(captureView, "user");
  expect(views).toHaveLength(2);
  expect(views[1]).toEqual({ items: await log.state(), seq: 3, fold: (await fullFold()).state });

  let plainViews = 0;
  await newLog().appendWith((view) => {
    plainViews += 1;
    expect(view.fold).toBeUndefined();
    return null;
  }, "user");
  expect(plainViews).toBe(1);
});

test("appendWith writes nothing for null and [] and resolves them", async () => {
  const log = newFoldedLog();
  await log.add({ title: "a", size: 1 }, "user");
  const before = await readFile(file, "utf8");
  expect(await log.appendWith(() => null, "user")).toBeNull();
  expect(await log.appendWith(async () => [], "user")).toEqual([]);
  expect(await readFile(file, "utf8")).toBe(before);
});

test("appendWith writes a list of add, remove and event with consecutive seqs and ids continuing the log's", async () => {
  const log = newFoldedLog();
  const first = await log.add({ title: "a", size: 1 }, "user");
  await log.add({ title: "b", size: 1 }, "user");
  const changes: Change<typeof idea.fields>[] = [
    { op: "add", data: { title: "c", size: 2 }, reason: "why" },
    { op: "remove", id: first.id },
    { op: "event", data: { note: "x" } },
    { op: "add", data: { title: "d", size: 3 } },
    { op: "remove", id: "idea-3" },
  ];
  const written = await log.appendWith(() => changes, "planner");
  expect(written?.map((action) => [action.seq, action.op, action.id, action.by])).toEqual([
    [3, "add", "idea-3", "planner"],
    [4, "remove", first.id, "planner"],
    [5, "event", undefined, "planner"],
    [6, "add", "idea-4", "planner"],
    [7, "remove", "idea-3", "planner"],
  ]);
  expect((await lines()).slice(2)).toEqual(JSON.parse(JSON.stringify(written)));
  expect((await log.state()).map((item) => [item.id, item.title])).toEqual([["idea-2", "b"], ["idea-4", "d"]]);
  expect(await newFoldedLog(throwingFold).folded()).toEqual(await fullFold());
});

test("appendWith writes nothing when a change is invalid or decide throws", async () => {
  const log = newFoldedLog();
  await log.add({ title: "a", size: 1 }, "user");
  const before = { log: await readFile(file, "utf8"), fold: await readFile(foldPath(), "utf8") };
  const valid: Change<typeof idea.fields> = { op: "add", data: { title: "ok", size: 1 } };
  const refusals: [Change<typeof idea.fields>[], ErrorCode][] = [
    [[valid, { op: "add", data: { title: "no size" } }], "invalid"],
    [[valid, { op: "add", data: { title: "bad", size: "1" as unknown as number } }], "invalid"],
    [[valid, { op: "remove", id: "idea-99" }], "not_found"],
    [[valid, { op: "remove", id: "idea-1" }, { op: "remove", id: "idea-1" }], "not_found"],
  ];
  for (const [changes, code] of refusals) {
    expect(await log.appendWith(() => changes, "user").catch((error: MemoryStoreError) => error.code)).toBe(code);
  }
  const thrown = new Error("decide failed");
  expect(await log.appendWith(() => { throw thrown; }, "user").catch((error: unknown) => error)).toBe(thrown);
  expect({ log: await readFile(file, "utf8"), fold: await readFile(foldPath(), "utf8") }).toEqual(before);
});

test("concurrent appendWith calls through separate Logs that add a key only when missing end with one item", async () => {
  const addKeyIfMissing = (view: LogView<typeof idea.fields>): Change<typeof idea.fields>[] =>
    view.items.some((item) => item.title === "key") ? [] : [{ op: "add", data: { title: "key", size: 1 } }];
  await Promise.all(Array.from({ length: 30 }, () => newLog().appendWith(addKeyIfMissing, "user")));
  expect((await newLog().state()).map((item) => item.title)).toEqual(["key"]);
}, 30_000);
