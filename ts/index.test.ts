import { expect, test } from "bun:test";

test("the library entry loads", async () => {
  expect(await import("./index.ts")).toBeDefined();
});
