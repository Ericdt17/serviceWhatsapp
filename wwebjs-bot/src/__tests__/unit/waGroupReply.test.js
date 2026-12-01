"use strict";

const {
  replyInWhatsappGroup,
  quoteIdCandidates,
} = require("../../lib/waGroupReply");
const {
  installSendLock,
  getSendLockDepth,
} = require("../../lib/waSendLock");

describe("quoteIdCandidates", () => {
  it("includes serialized, short id, and group-prefixed keys", () => {
    const ids = quoteIdCandidates(
      { id: { _serialized: "false_120363@g.us_ABC", id: "ABC", remote: "120363@g.us" } },
      "120363@g.us"
    );
    expect(ids).toEqual(
      expect.arrayContaining([
        "false_120363@g.us_ABC",
        "ABC",
        "false_120363@g.us_ABC",
      ])
    );
  });
});

describe("replyInWhatsappGroup", () => {
  it("sends a quoted reply via puppeteer Store lookup first", async () => {
    const evaluate = jest.fn().mockResolvedValue({
      ok: true,
      quoted: true,
      usedId: "false_120363@g.us_ABC",
    });
    const sendMessage = jest.fn();
    const msg = {
      id: { _serialized: "false_120363@g.us_ABC", id: "ABC" },
      reply: jest.fn(),
    };

    await replyInWhatsappGroup({
      client: { sendMessage, pupPage: { evaluate, isClosed: () => false } },
      whatsappGroupId: "120363@g.us",
      msg,
      text: "Commande déjà enregistrée (143)",
    });

    expect(evaluate).toHaveBeenCalledWith(
      expect.any(Function),
      "120363@g.us",
      "Commande déjà enregistrée (143)",
      expect.arrayContaining(["false_120363@g.us_ABC", "ABC"])
    );
    expect(sendMessage).not.toHaveBeenCalled();
    expect(msg.reply).not.toHaveBeenCalled();
  });

  it("does not fall back when puppeteer sent a quote even if ok is false", async () => {
    const evaluate = jest.fn().mockResolvedValue({
      ok: false,
      quoted: true,
      usedId: "false_120363@g.us_ABC",
    });
    const sendMessage = jest.fn();
    const msg = {
      id: { _serialized: "false_120363@g.us_ABC", id: "ABC" },
      reply: jest.fn(),
    };

    await replyInWhatsappGroup({
      client: { sendMessage, pupPage: { evaluate, isClosed: () => false } },
      whatsappGroupId: "120363@g.us",
      msg,
      text: "Commande déjà enregistrée (143)",
    });

    expect(sendMessage).not.toHaveBeenCalled();
    expect(msg.reply).not.toHaveBeenCalled();
  });

  it("falls back to msg.reply with explicit group chatId", async () => {
    const evaluate = jest.fn().mockResolvedValue({
      ok: false,
      error: "quoted_msg_not_in_store",
    });
    const sendMessage = jest.fn();
    const msg = {
      id: { _serialized: "false_120363@g.us_ABC", id: "ABC" },
      reply: jest.fn().mockResolvedValue(undefined),
    };

    await replyInWhatsappGroup({
      client: { sendMessage, pupPage: { evaluate, isClosed: () => false } },
      whatsappGroupId: "120363@g.us",
      msg,
      text: "hello",
    });

    expect(msg.reply).toHaveBeenCalledWith("hello", "120363@g.us", {
      sendSeen: false,
      ignoreQuoteErrors: false,
    });
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("sends to the group with quotedMessageId when puppeteer is unavailable", async () => {
    const sendMessage = jest.fn().mockResolvedValue({});
    const msg = { id: { _serialized: "false_120363@g.us_ABC" } };

    await replyInWhatsappGroup({
      client: { sendMessage },
      whatsappGroupId: "120363@g.us",
      msg,
      text: "Commande déjà enregistrée (143)",
    });

    expect(sendMessage).toHaveBeenCalledWith(
      "120363@g.us",
      "Commande déjà enregistrée (143)",
      expect.objectContaining({
        quotedMessageId: "false_120363@g.us_ABC",
        sendSeen: false,
        ignoreQuoteErrors: false,
      })
    );
  });

  it("falls back to unquoted group send if quote fails", async () => {
    const sendMessage = jest
      .fn()
      .mockRejectedValueOnce(new Error("Could not get the quoted message."))
      .mockResolvedValueOnce({});
    const msg = { id: { _serialized: "msg-1" } };

    await replyInWhatsappGroup({
      client: { sendMessage },
      whatsappGroupId: "120363@g.us",
      msg,
      text: "hello",
    });

    expect(sendMessage).toHaveBeenNthCalledWith(2, "120363@g.us", "hello", {
      sendSeen: false,
    });
  });

  it("falls back to msg.reply if group send is unavailable", async () => {
    const msg = {
      id: { _serialized: "msg-1" },
      reply: jest.fn().mockResolvedValue(undefined),
    };

    await replyInWhatsappGroup({
      client: {},
      whatsappGroupId: "120363@g.us",
      msg,
      text: "hello",
    });

    expect(msg.reply).toHaveBeenCalledWith("hello", "120363@g.us", {
      sendSeen: false,
      ignoreQuoteErrors: false,
    });
  });

  it("runs the puppeteer quoted send inside the send lock", async () => {
    let depthDuringEvaluate = null;
    const evaluate = jest.fn(async () => {
      depthDuringEvaluate = getSendLockDepth();
      return { ok: true, quoted: true, usedId: "false_120363@g.us_ABC" };
    });

    await replyInWhatsappGroup({
      client: { pupPage: { evaluate, isClosed: () => false } },
      whatsappGroupId: "120363@g.us",
      msg: { id: { _serialized: "false_120363@g.us_ABC", id: "ABC" } },
      text: "hello",
    });

    expect(depthDuringEvaluate).toBe(1);
    expect(getSendLockDepth()).toBe(0);
  });

  it("falls back to a locked client.sendMessage without deadlock when the puppeteer send fails", async () => {
    const rawSend = jest.fn().mockResolvedValue(undefined);
    const evaluate = jest.fn().mockResolvedValue({
      ok: false,
      error: "quoted_msg_not_in_store",
    });
    const client = {
      sendMessage: rawSend,
      pupPage: { evaluate, isClosed: () => false },
    };
    installSendLock(client);
    // Production wiring: Message.reply ends in the locked client.sendMessage.
    const msg = {
      id: { _serialized: "false_120363@g.us_ABC", id: "ABC" },
      reply: (text, chatId, options) =>
        client.sendMessage(chatId, text, options),
    };

    await expect(
      replyInWhatsappGroup({
        client,
        whatsappGroupId: "120363@g.us",
        msg,
        text: "hello",
      })
    ).resolves.toBeUndefined();

    expect(rawSend).toHaveBeenCalledTimes(1);
    expect(rawSend).toHaveBeenCalledWith("120363@g.us", "hello", {
      sendSeen: false,
      ignoreQuoteErrors: false,
    });
    expect(getSendLockDepth()).toBe(0);
  });

  describe("with a group allowlist", () => {
    const prevAllow = process.env.WA_SEND_GROUP_ALLOWLIST;

    afterEach(() => {
      if (prevAllow === undefined) delete process.env.WA_SEND_GROUP_ALLOWLIST;
      else process.env.WA_SEND_GROUP_ALLOWLIST = prevAllow;
      jest.restoreAllMocks();
    });

    it("skips every send path for an unlisted group and logs it", async () => {
      process.env.WA_SEND_GROUP_ALLOWLIST = "111@g.us";
      const log = jest.spyOn(console, "log").mockImplementation(() => {});
      const evaluate = jest.fn();
      const sendMessage = jest.fn();
      const msg = { id: { _serialized: "m1", id: "m1" }, reply: jest.fn() };

      await expect(
        replyInWhatsappGroup({
          client: { sendMessage, pupPage: { evaluate, isClosed: () => false } },
          whatsappGroupId: "999@g.us",
          msg,
          text: "hello",
        })
      ).resolves.toBeUndefined();

      expect(evaluate).not.toHaveBeenCalled();
      expect(msg.reply).not.toHaveBeenCalled();
      expect(sendMessage).not.toHaveBeenCalled();
      expect(log.mock.calls.flat().join(" ")).toMatch(/allowlist/i);
    });

    it("still sends to a listed group", async () => {
      process.env.WA_SEND_GROUP_ALLOWLIST = "120363@g.us";
      const evaluate = jest.fn().mockResolvedValue({ ok: true, quoted: true });

      await replyInWhatsappGroup({
        client: { pupPage: { evaluate, isClosed: () => false } },
        whatsappGroupId: "120363@g.us",
        msg: { id: { _serialized: "m1", id: "m1" } },
        text: "hello",
      });

      expect(evaluate).toHaveBeenCalledTimes(1);
    });
  });
});
