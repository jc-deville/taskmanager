import { test, expect } from "bun:test";
import { appRef } from "../src/links";

const teams = (ref: string) => ({ kind: "teams" as const, ref, label: "Chat" });

test("a Teams message link opens with the msteams scheme", () => {
  const web = "https://teams.microsoft.com/l/message/19:abc@thread.v2/1700000000000?context=%7B%7D";
  expect(appRef(teams(web))).toBe("msteams://teams.microsoft.com/l/message/19:abc@thread.v2/1700000000000?context=%7B%7D");
});

test("a link with no native form opens as its stored web link", () => {
  expect(appRef(teams("teams:19:abc"))).toBeUndefined();
  expect(appRef({ kind: "url", ref: "https://example.com/page", label: "Page" })).toBeUndefined();
  expect(appRef({ kind: "email", ref: "https://outlook.office.com/owa/?ItemID=x", label: "Mail" })).toBeUndefined();
});

test("only a teams.microsoft.com https link is rewritten", () => {
  expect(appRef(teams("https://evil.example.com/l/message/1"))).toBeUndefined();
  expect(appRef(teams("javascript:alert(1)"))).toBeUndefined();
});
