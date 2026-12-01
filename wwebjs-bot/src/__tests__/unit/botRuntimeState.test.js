"use strict";

const botRuntimeState = require("../../lib/botRuntimeState");

describe("botRuntimeState lastReadyAt", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-01T10:00:00.000Z"));
    botRuntimeState.resetForTests();
  });

  afterEach(() => {
    jest.useRealTimers();
    botRuntimeState.resetForTests();
  });

  it("is null before the client was ever ready", () => {
    expect(botRuntimeState.getLastReadyAt()).toBeNull();
  });

  it("is stamped with an ISO time when the client becomes ready", () => {
    botRuntimeState.setClientReady(true);
    expect(botRuntimeState.getLastReadyAt()).toBe("2026-12-01T10:00:00.000Z");
  });

  it("stays in place when ready drops", () => {
    botRuntimeState.setClientReady(true);
    jest.setSystemTime(new Date("2026-12-01T10:05:00.000Z"));
    botRuntimeState.setClientReady(false);
    expect(botRuntimeState.isClientReady()).toBe(false);
    expect(botRuntimeState.getLastReadyAt()).toBe("2026-12-01T10:00:00.000Z");
  });

  it("is not restamped when ready is set again while already ready", () => {
    botRuntimeState.setClientReady(true);
    jest.setSystemTime(new Date("2026-12-01T10:05:00.000Z"));
    botRuntimeState.setClientReady(true);
    expect(botRuntimeState.getLastReadyAt()).toBe("2026-12-01T10:00:00.000Z");
  });

  it("moves to the latest transition after a reconnect", () => {
    botRuntimeState.setClientReady(true);
    botRuntimeState.setClientReady(false);
    jest.setSystemTime(new Date("2026-12-01T10:30:00.000Z"));
    botRuntimeState.setClientReady(true);
    expect(botRuntimeState.getLastReadyAt()).toBe("2026-12-01T10:30:00.000Z");
  });
});
