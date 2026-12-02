"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  createSendTextLedger,
  LedgerUnavailableError,
  ledgerConfig,
} = require("../../lib/sendTextLedger");

describe("sendTextLedger", () => {
  let dir;
  let filePath;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "send-text-ledger-"));
    filePath = path.join(dir, "ledger.json");
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function readFile() {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  }

  it("returns null for an id it has never seen", () => {
    const ledger = createSendTextLedger({ filePath });
    expect(ledger.isAvailable()).toBe(true);
    expect(ledger.get("req-1")).toBeNull();
  });

  it("persists started before the send", () => {
    const ledger = createSendTextLedger({ filePath });

    expect(ledger.begin("req-1", { groupId: "1@g.us" })).toEqual({
      action: "send",
    });

    expect(readFile().entries["req-1"].status).toBe("started");
    expect(ledger.get("req-1")).toEqual({
      status: "started",
      messageId: null,
      error: null,
    });
  });

  it("persists sent with the message id and replays it without a new send", () => {
    const ledger = createSendTextLedger({ filePath });
    ledger.begin("req-1");
    ledger.markSent("req-1", "true_1@g.us_ABC");

    expect(readFile().entries["req-1"]).toEqual(
      expect.objectContaining({ status: "sent", messageId: "true_1@g.us_ABC" })
    );
    expect(ledger.begin("req-1")).toEqual({
      action: "replay",
      messageId: "true_1@g.us_ABC",
    });
  });

  it("keeps a null message id when the library returned none", () => {
    const ledger = createSendTextLedger({ filePath });
    ledger.begin("req-1");
    ledger.markSent("req-1", null);

    expect(ledger.begin("req-1")).toEqual({ action: "replay", messageId: null });
  });

  it("returns the same message id from a new instance reading the same file", () => {
    const first = createSendTextLedger({ filePath });
    first.begin("req-1");
    first.markSent("req-1", "true_1@g.us_ABC");

    const second = createSendTextLedger({ filePath });
    expect(second.get("req-1")).toEqual({
      status: "sent",
      messageId: "true_1@g.us_ABC",
      error: null,
    });
    expect(second.begin("req-1")).toEqual({
      action: "replay",
      messageId: "true_1@g.us_ABC",
    });
  });

  it("reloads as started after a crash between started and sent, and does not send again", () => {
    const first = createSendTextLedger({ filePath });
    first.begin("req-1");
    // process dies here: no markSent, no markFailed

    const second = createSendTextLedger({ filePath });
    expect(second.get("req-1").status).toBe("started");
    expect(second.begin("req-1")).toEqual({ action: "in_progress" });
  });

  it("reports in_progress for a second begin while the first is still started", () => {
    const ledger = createSendTextLedger({ filePath });
    expect(ledger.begin("req-1")).toEqual({ action: "send" });
    expect(ledger.begin("req-1")).toEqual({ action: "in_progress" });
  });

  it("persists failed with the error code and lets a later begin send again", () => {
    const ledger = createSendTextLedger({ filePath });
    ledger.begin("req-1");
    ledger.markFailed("req-1", "send_failed");

    expect(readFile().entries["req-1"]).toEqual(
      expect.objectContaining({ status: "failed", error: "send_failed" })
    );
    expect(ledger.get("req-1")).toEqual({
      status: "failed",
      messageId: null,
      error: "send_failed",
    });

    expect(ledger.begin("req-1")).toEqual({ action: "send" });
    expect(readFile().entries["req-1"].status).toBe("started");
  });

  it("writes atomically: valid JSON on disk and no temp file left behind", () => {
    const ledger = createSendTextLedger({ filePath });
    ledger.begin("req-1");
    ledger.markSent("req-1", "id-1");

    expect(() => readFile()).not.toThrow();
    expect(fs.readdirSync(dir)).toEqual(["ledger.json"]);
  });

  it("throws and records nothing when the started write fails", () => {
    const ledger = createSendTextLedger({ filePath });
    jest.spyOn(fs, "renameSync").mockImplementation(() => {
      throw new Error("disk full");
    });

    expect(() => ledger.begin("req-1")).toThrow(LedgerUnavailableError);

    jest.restoreAllMocks();
    expect(ledger.get("req-1")).toBeNull();
    expect(fs.existsSync(filePath)).toBe(false);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("keeps a failed row as failed when the retry's started write fails", () => {
    const ledger = createSendTextLedger({ filePath });
    ledger.begin("req-1");
    ledger.markFailed("req-1", "send_failed");
    jest.spyOn(fs, "renameSync").mockImplementation(() => {
      throw new Error("disk full");
    });

    expect(() => ledger.begin("req-1")).toThrow(LedgerUnavailableError);

    jest.restoreAllMocks();
    expect(ledger.get("req-1").status).toBe("failed");
  });

  it("does not throw when the sent write fails; the file still says started", () => {
    const ledger = createSendTextLedger({ filePath });
    ledger.begin("req-1");
    jest.spyOn(fs, "renameSync").mockImplementation(() => {
      throw new Error("disk full");
    });
    jest.spyOn(console, "error").mockImplementation(() => {});

    expect(() => ledger.markSent("req-1", "id-1")).not.toThrow();

    jest.restoreAllMocks();
    expect(ledger.get("req-1").status).toBe("sent");
    expect(createSendTextLedger({ filePath }).get("req-1").status).toBe(
      "started"
    );
  });

  it("fails closed on an unparsable file and leaves the file untouched", () => {
    fs.writeFileSync(filePath, "{ not json", "utf8");
    jest.spyOn(console, "error").mockImplementation(() => {});

    const ledger = createSendTextLedger({ filePath });

    expect(ledger.isAvailable()).toBe(false);
    expect(() => ledger.get("req-1")).toThrow(LedgerUnavailableError);
    expect(() => ledger.begin("req-1")).toThrow(LedgerUnavailableError);
    expect(fs.readFileSync(filePath, "utf8")).toBe("{ not json");
  });

  it("fails closed on a file with the wrong shape", () => {
    fs.writeFileSync(filePath, JSON.stringify({ entries: [] }), "utf8");
    jest.spyOn(console, "error").mockImplementation(() => {});

    const ledger = createSendTextLedger({ filePath });
    expect(ledger.isAvailable()).toBe(false);
  });

  it("evicts the oldest sent and failed rows at the max, never a started row", () => {
    const ledger = createSendTextLedger({ filePath, maxEntries: 2 });
    ledger.begin("stuck"); // stays started
    ledger.begin("b");
    ledger.markSent("b", "id-b");
    ledger.begin("c");
    ledger.markFailed("c", "send_failed");
    ledger.begin("d");
    ledger.markSent("d", "id-d");

    expect(ledger.get("stuck").status).toBe("started");
    expect(ledger.get("b")).toBeNull();
    expect(ledger.get("c")).toBeNull();
    expect(ledger.get("d").status).toBe("sent");
    expect(Object.keys(readFile().entries).sort()).toEqual(["d", "stuck"]);
  });

  it("keeps every started row even when they exceed the max", () => {
    const ledger = createSendTextLedger({ filePath, maxEntries: 1 });
    ledger.begin("a");
    ledger.begin("b");
    ledger.begin("c");

    expect(ledger.get("a").status).toBe("started");
    expect(ledger.get("b").status).toBe("started");
    expect(ledger.get("c").status).toBe("started");
  });

  it("creates the data directory when it does not exist", () => {
    const nested = path.join(dir, "data", "ledger.json");
    const ledger = createSendTextLedger({ filePath: nested });
    ledger.begin("req-1");
    expect(fs.existsSync(nested)).toBe(true);
  });

  describe("ledgerConfig", () => {
    const prevFile = process.env.WA_SEND_LEDGER_FILE;
    const prevMax = process.env.WA_SEND_LEDGER_MAX_ENTRIES;

    afterEach(() => {
      if (prevFile === undefined) delete process.env.WA_SEND_LEDGER_FILE;
      else process.env.WA_SEND_LEDGER_FILE = prevFile;
      if (prevMax === undefined) delete process.env.WA_SEND_LEDGER_MAX_ENTRIES;
      else process.env.WA_SEND_LEDGER_MAX_ENTRIES = prevMax;
    });

    it("defaults to data/send-text-ledger.json and 5000 entries", () => {
      delete process.env.WA_SEND_LEDGER_FILE;
      delete process.env.WA_SEND_LEDGER_MAX_ENTRIES;
      expect(ledgerConfig()).toEqual({
        filePath: path.join(process.cwd(), "data/send-text-ledger.json"),
        maxEntries: 5000,
      });
    });

    it("reads the file and max from env, falling back on an invalid max", () => {
      process.env.WA_SEND_LEDGER_FILE = "/tmp/custom-ledger.json";
      process.env.WA_SEND_LEDGER_MAX_ENTRIES = "42";
      expect(ledgerConfig()).toEqual({
        filePath: "/tmp/custom-ledger.json",
        maxEntries: 42,
      });
      process.env.WA_SEND_LEDGER_MAX_ENTRIES = "nope";
      expect(ledgerConfig().maxEntries).toBe(5000);
    });
  });
});
