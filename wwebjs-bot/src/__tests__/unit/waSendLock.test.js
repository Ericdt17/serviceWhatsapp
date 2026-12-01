"use strict";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("waSendLock", () => {
  let lock;
  let prevInterval;

  beforeEach(() => {
    prevInterval = process.env.WA_SEND_MIN_INTERVAL_MS;
    process.env.WA_SEND_MIN_INTERVAL_MS = "1000";
    jest.useFakeTimers();
    jest.resetModules();
    lock = require("../../lib/waSendLock");
  });

  afterEach(() => {
    jest.useRealTimers();
    if (prevInterval === undefined) delete process.env.WA_SEND_MIN_INTERVAL_MS;
    else process.env.WA_SEND_MIN_INTERVAL_MS = prevInterval;
  });

  it("starts the first send immediately and returns its result", async () => {
    const fn = jest.fn().mockResolvedValue("msg-1");
    await expect(lock.withSendLock(fn)).resolves.toBe("msg-1");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("runs two overlapping calls one after the other", async () => {
    const events = [];
    const first = deferred();

    const p1 = lock.withSendLock(async () => {
      events.push("start1");
      await first.promise;
      events.push("end1");
    });
    const p2 = lock.withSendLock(async () => {
      events.push("start2");
    });

    await jest.advanceTimersByTimeAsync(5000);
    expect(events).toEqual(["start1"]);

    first.resolve();
    await p1;
    await jest.advanceTimersByTimeAsync(1000);
    await p2;

    expect(events).toEqual(["start1", "end1", "start2"]);
  });

  it("starts the second send at least the minimum interval after the first settles", async () => {
    const first = deferred();
    let firstSettledAt = null;
    let secondStartedAt = null;

    const p1 = lock.withSendLock(() => first.promise);
    const p2 = lock.withSendLock(async () => {
      secondStartedAt = Date.now();
    });

    await jest.advanceTimersByTimeAsync(250);
    first.resolve();
    await p1;
    firstSettledAt = Date.now();

    await jest.advanceTimersByTimeAsync(999);
    expect(secondStartedAt).toBeNull();

    await jest.advanceTimersByTimeAsync(1);
    await p2;
    expect(secondStartedAt - firstSettledAt).toBeGreaterThanOrEqual(1000);
  });

  it("does not wait when the previous send settled longer ago than the interval", async () => {
    await lock.withSendLock(async () => {});
    await jest.advanceTimersByTimeAsync(1500);

    const fn = jest.fn().mockResolvedValue("ok");
    await expect(lock.withSendLock(fn)).resolves.toBe("ok");
  });

  it("releases the lock when a send throws", async () => {
    const p1 = lock.withSendLock(async () => {
      throw new Error("boom");
    });
    const rejected = expect(p1).rejects.toThrow("boom");
    const second = jest.fn().mockResolvedValue("after");
    const p2 = lock.withSendLock(second);

    await rejected;
    await jest.advanceTimersByTimeAsync(1000);
    await expect(p2).resolves.toBe("after");
    expect(lock.getSendLockDepth()).toBe(0);
  });

  it("reports depth as in-flight plus waiters", async () => {
    expect(lock.getSendLockDepth()).toBe(0);
    const first = deferred();

    const p1 = lock.withSendLock(() => first.promise);
    expect(lock.getSendLockDepth()).toBe(1);
    const p2 = lock.withSendLock(async () => {});
    expect(lock.getSendLockDepth()).toBe(2);

    first.resolve();
    await p1;
    expect(lock.getSendLockDepth()).toBe(1);

    await jest.advanceTimersByTimeAsync(1000);
    await p2;
    expect(lock.getSendLockDepth()).toBe(0);
  });

  it("keeps the lock but drops the gap when the interval is 0", async () => {
    process.env.WA_SEND_MIN_INTERVAL_MS = "0";
    const events = [];
    const first = deferred();

    const p1 = lock.withSendLock(async () => {
      events.push("start1");
      await first.promise;
      events.push("end1");
    });
    const p2 = lock.withSendLock(async () => {
      events.push("start2");
    });

    await Promise.resolve();
    expect(events).toEqual(["start1"]);

    first.resolve();
    await p1;
    await p2;
    expect(events).toEqual(["start1", "end1", "start2"]);
  });

  it("defaults the interval to 1000 ms when unset or invalid", () => {
    delete process.env.WA_SEND_MIN_INTERVAL_MS;
    expect(lock.getMinIntervalMs()).toBe(1000);
    process.env.WA_SEND_MIN_INTERVAL_MS = "abc";
    expect(lock.getMinIntervalMs()).toBe(1000);
    process.env.WA_SEND_MIN_INTERVAL_MS = "-5";
    expect(lock.getMinIntervalMs()).toBe(1000);
    process.env.WA_SEND_MIN_INTERVAL_MS = "250";
    expect(lock.getMinIntervalMs()).toBe(250);
    process.env.WA_SEND_MIN_INTERVAL_MS = "0";
    expect(lock.getMinIntervalMs()).toBe(0);
  });

  describe("installSendLock", () => {
    it("serializes client.sendMessage and keeps arguments, this and result", async () => {
      process.env.WA_SEND_MIN_INTERVAL_MS = "0";
      const first = deferred();
      const calls = [];
      const client = {
        name: "client",
        sendMessage(chatId, content, options) {
          calls.push({ self: this, chatId, content, options });
          return calls.length === 1 ? first.promise : Promise.resolve("second");
        },
      };

      lock.installSendLock(client);

      const p1 = client.sendMessage("a@g.us", "one", { sendSeen: false });
      const p2 = client.sendMessage("b@g.us", "two");

      await Promise.resolve();
      expect(calls).toHaveLength(1);
      expect(calls[0]).toEqual({
        self: client,
        chatId: "a@g.us",
        content: "one",
        options: { sendSeen: false },
      });

      first.resolve("first");
      await expect(p1).resolves.toBe("first");
      await expect(p2).resolves.toBe("second");
      expect(calls).toHaveLength(2);
    });

    it("does not wrap twice, so a second install cannot deadlock", async () => {
      process.env.WA_SEND_MIN_INTERVAL_MS = "0";
      const original = jest.fn().mockResolvedValue("ok");
      const client = { sendMessage: original };

      lock.installSendLock(client);
      const wrapped = client.sendMessage;
      lock.installSendLock(client);

      expect(client.sendMessage).toBe(wrapped);
      await expect(client.sendMessage("a@g.us", "hi")).resolves.toBe("ok");
      expect(original).toHaveBeenCalledTimes(1);
    });
  });

  describe("installSendLock with a group allowlist", () => {
    const prevAllow = process.env.WA_SEND_GROUP_ALLOWLIST;

    beforeEach(() => {
      process.env.WA_SEND_MIN_INTERVAL_MS = "0";
      process.env.WA_SEND_GROUP_ALLOWLIST = "111@g.us";
    });

    afterEach(() => {
      if (prevAllow === undefined) delete process.env.WA_SEND_GROUP_ALLOWLIST;
      else process.env.WA_SEND_GROUP_ALLOWLIST = prevAllow;
    });

    it("rejects a send to an unlisted group with a typed error and never calls the client", async () => {
      const original = jest.fn().mockResolvedValue("ok");
      const client = { sendMessage: original };
      lock.installSendLock(client);

      await expect(client.sendMessage("999@g.us", "hi")).rejects.toMatchObject({
        code: "group_not_allowed",
      });
      expect(original).not.toHaveBeenCalled();
      expect(lock.getSendLockDepth()).toBe(0);
    });

    it("lets a listed group and a DM through", async () => {
      const original = jest.fn().mockResolvedValue("ok");
      const client = { sendMessage: original };
      lock.installSendLock(client);

      await expect(client.sendMessage("111@g.us", "hi")).resolves.toBe("ok");
      await expect(client.sendMessage("237690123456@c.us", "hi")).resolves.toBe("ok");
      expect(original).toHaveBeenCalledTimes(2);
    });
  });
});
