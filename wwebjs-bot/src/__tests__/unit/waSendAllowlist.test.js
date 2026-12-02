"use strict";

const {
  getGroupAllowlist,
  isGroupSendAllowed,
  assertGroupSendAllowed,
  GroupNotAllowedError,
} = require("../../lib/waSendAllowlist");

describe("waSendAllowlist", () => {
  const prev = process.env.WA_SEND_GROUP_ALLOWLIST;

  afterEach(() => {
    if (prev === undefined) delete process.env.WA_SEND_GROUP_ALLOWLIST;
    else process.env.WA_SEND_GROUP_ALLOWLIST = prev;
  });

  it("has no restriction when unset or empty", () => {
    delete process.env.WA_SEND_GROUP_ALLOWLIST;
    expect(getGroupAllowlist()).toBeNull();
    expect(isGroupSendAllowed("111@g.us")).toBe(true);

    process.env.WA_SEND_GROUP_ALLOWLIST = "  ,  ";
    expect(getGroupAllowlist()).toBeNull();
    expect(isGroupSendAllowed("111@g.us")).toBe(true);
  });

  it("parses a comma-separated list and ignores blanks and spaces", () => {
    process.env.WA_SEND_GROUP_ALLOWLIST = " 111@g.us , ,222@g.us,";
    expect([...getGroupAllowlist()].sort()).toEqual(["111@g.us", "222@g.us"]);
  });

  it("allows a listed group and refuses an unlisted group", () => {
    process.env.WA_SEND_GROUP_ALLOWLIST = "111@g.us,222@g.us";
    expect(isGroupSendAllowed("111@g.us")).toBe(true);
    expect(isGroupSendAllowed("222@g.us")).toBe(true);
    expect(isGroupSendAllowed("999@g.us")).toBe(false);
  });

  it("never filters direct messages", () => {
    process.env.WA_SEND_GROUP_ALLOWLIST = "111@g.us";
    expect(isGroupSendAllowed("237690123456@c.us")).toBe(true);
    expect(isGroupSendAllowed("185533997277186@lid")).toBe(true);
  });

  it("does not treat a non-string chat id as a group", () => {
    process.env.WA_SEND_GROUP_ALLOWLIST = "111@g.us";
    expect(isGroupSendAllowed(undefined)).toBe(true);
    expect(isGroupSendAllowed({ _serialized: "999@g.us" })).toBe(false);
    expect(isGroupSendAllowed({ _serialized: "111@g.us" })).toBe(true);
  });

  it("assertGroupSendAllowed throws a typed error with a stable code", () => {
    process.env.WA_SEND_GROUP_ALLOWLIST = "111@g.us";
    expect(() => assertGroupSendAllowed("111@g.us")).not.toThrow();
    let thrown;
    try {
      assertGroupSendAllowed("999@g.us");
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(GroupNotAllowedError);
    expect(thrown.code).toBe("group_not_allowed");
  });
});
