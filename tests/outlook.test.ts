import { test, expect } from "bun:test";
import { validMessageId, openMessage } from "../src/outlook";

const ID = "<DSAPR08MB2551000A38D2919DB2C36B@example.prod.outlook.com>";

test("an internet message id of the usual shape is accepted", () => {
  expect(validMessageId(ID)).toBe(true);
});

test("a message id with quotes, spaces, shell characters or no angle brackets is refused", () => {
  for (const bad of ["", "abc@example.com", "<a b@example.com>", "<a'b@example.com>", '<a"b@example.com>', "<a;b@example.com>", "<a$(x)@example.com>", "<a@b>c>", 5, null])
    expect(validMessageId(bad as any)).toBe(false);
});

test("opening a message hands only a valid id to the runner", async () => {
  const seen: string[] = [];
  const run = async (id: string) => (seen.push(id), true);
  expect(await openMessage(ID, run)).toBe(true);
  expect(await openMessage("<x y@z>", run)).toBe(false);
  expect(seen).toEqual([ID]);
});
