"use strict";

const { EventEmitter } = require("events");
const { createBrowserLinkWatch } = require("../../lib/waBrowserLink");

function setup({ shuttingDown = false } = {}) {
  const onLost = jest.fn();
  const state = { shuttingDown };
  const link = createBrowserLinkWatch({
    isShuttingDown: () => state.shuttingDown,
    onLost,
  });
  const client = { pupBrowser: new EventEmitter() };
  return { link, client, onLost, state };
}

describe("waBrowserLink", () => {
  it("reports a lost link when the browser disconnects on its own", () => {
    const { link, client, onLost } = setup();
    expect(link.watch(client)).toBe(true);

    client.pupBrowser.emit("disconnected");

    expect(onLost).toHaveBeenCalledTimes(1);
  });

  it("does not report while the bot is shutting down", () => {
    const { link, client, onLost, state } = setup();
    link.watch(client);
    state.shuttingDown = true;

    client.pupBrowser.emit("disconnected");

    expect(onLost).not.toHaveBeenCalled();
  });

  it("does not report the close that follows a WhatsApp disconnect", () => {
    const { link, client, onLost } = setup();
    link.watch(client);
    link.expectClose();

    client.pupBrowser.emit("disconnected");

    expect(onLost).not.toHaveBeenCalled();
  });

  it("reports again once a new browser is in use after a reconnect", () => {
    const { link, client, onLost } = setup();
    link.watch(client);
    link.expectClose();
    client.pupBrowser.emit("disconnected");

    client.pupBrowser = new EventEmitter();
    link.reset();
    expect(link.watch(client)).toBe(true);
    client.pupBrowser.emit("disconnected");

    expect(onLost).toHaveBeenCalledTimes(1);
  });

  it("watches each browser once, however often watch is called", () => {
    const { link, client, onLost } = setup();
    expect(link.watch(client)).toBe(true);
    expect(link.watch(client)).toBe(false);
    expect(link.watch(client)).toBe(false);

    client.pupBrowser.emit("disconnected");

    expect(onLost).toHaveBeenCalledTimes(1);
    expect(client.pupBrowser.listenerCount("disconnected")).toBe(1);
  });

  it("does nothing before the browser exists", () => {
    const { link, onLost } = setup();
    expect(link.watch({})).toBe(false);
    expect(link.watch(null)).toBe(false);
    expect(onLost).not.toHaveBeenCalled();
  });
});
