"use strict";

jest.mock("../../services/coreApiClient", () => ({
  checkCoreApiHealth: jest.fn().mockResolvedValue({ ok: true }),
}));
jest.mock("../../lib/botAlerts", () => ({
  notifyCoreApiHealthDown: jest.fn(),
  notifyCoreApiHealthRecovered: jest.fn(),
}));

const coreApi = require("../../services/coreApiClient");
const {
  getBotHealthStatus,
  readWhatsappState,
} = require("../../lib/botHealthStatus");

function clientReturning(state) {
  return { getState: jest.fn().mockResolvedValue(state) };
}

function clientThrowing(message) {
  return { getState: jest.fn().mockRejectedValue(new Error(message)) };
}

describe("readWhatsappState", () => {
  afterEach(() => {
    jest.useRealTimers();
    delete process.env.BOT_STATE_READ_TIMEOUT_MS;
  });

  it("returns the state when the page answers", async () => {
    await expect(readWhatsappState(clientReturning("CONNECTED"))).resolves.toEqual({
      state: "CONNECTED",
      reachable: true,
    });
  });

  it("is reachable with a null state when the page answers nothing", async () => {
    await expect(readWhatsappState(clientReturning(null))).resolves.toEqual({
      state: null,
      reachable: true,
    });
  });

  it("is unreachable when the read throws (lost page)", async () => {
    const client = clientThrowing("Attempted to use detached Frame 'ABC'.");
    await expect(readWhatsappState(client)).resolves.toEqual({
      state: null,
      reachable: false,
    });
  });

  it("is unreachable when the read never answers", async () => {
    jest.useFakeTimers();
    process.env.BOT_STATE_READ_TIMEOUT_MS = "50";
    const client = { getState: () => new Promise(() => {}) };

    const pending = readWhatsappState(client);
    await jest.advanceTimersByTimeAsync(60);

    await expect(pending).resolves.toEqual({ state: null, reachable: false });
  });
});

describe("getBotHealthStatus", () => {
  beforeEach(() => {
    coreApi.checkCoreApiHealth.mockReset();
    coreApi.checkCoreApiHealth.mockResolvedValue({ ok: true });
  });

  it("is ready when the client is ready and the page answers CONNECTED", async () => {
    const status = await getBotHealthStatus({
      client: clientReturning("CONNECTED"),
      clientReady: true,
    });

    expect(status.ready).toBe(true);
    expect(status.pageReachable).toBe(true);
    expect(status.state).toBe("CONNECTED");
  });

  it("is NOT ready when the ready event fired but the page is lost", async () => {
    const status = await getBotHealthStatus({
      client: clientThrowing("Attempted to use detached Frame 'ABC'."),
      clientReady: true,
    });

    expect(status.ready).toBe(false);
    expect(status.pageReachable).toBe(false);
    expect(status.clientReady).toBe(true);
    expect(status.state).toBeNull();
    expect(coreApi.checkCoreApiHealth).not.toHaveBeenCalled();
  });

  it("is ready through the fallback: page CONNECTED before the ready event", async () => {
    const status = await getBotHealthStatus({
      client: clientReturning("CONNECTED"),
      clientReady: false,
    });

    expect(status.ready).toBe(true);
  });

  it("is not ready before the client has started", async () => {
    const status = await getBotHealthStatus({
      client: clientThrowing("Cannot read properties of undefined"),
      clientReady: false,
    });

    expect(status.ready).toBe(false);
    expect(status.pageReachable).toBe(false);
  });
});
