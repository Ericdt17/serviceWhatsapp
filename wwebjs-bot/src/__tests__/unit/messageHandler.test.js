"use strict";

jest.mock("../../config", () => ({
  USE_CORE_API: true,
  GROUP_ID: null,
  AI_DELIVERY_FALLBACK_ENABLED: false,
  FORMAT_REMINDER_ENABLED: false,
  SEND_CONFIRMATIONS: "false",
}));

jest.mock("../../db", () => ({
  findDeliveryByMessageId: jest.fn(),
  findDeliveryByPhoneForUpdate: jest.fn(),
}));

jest.mock("../../utils/group-manager", () => ({
  getGroup: jest.fn(),
}));

jest.mock("../../handlers/statusUpdateHandler", () => ({
  handleStatusUpdate: jest.fn(),
}));

jest.mock("../../services/coreApiClient", () => ({
  getClientByWhatsappGroup: jest.fn(),
}));

jest.mock("../../handlers/deliveryHandler", () => ({
  handleDelivery: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("../../lib/botAlerts", () => ({
  notifyClientLookupFailed: jest.fn(),
  notifyMessageError: jest.fn(),
}));

jest.mock("../../handlers/staffCommands", () => ({
  handleStaffCommand: jest.fn().mockResolvedValue(false),
}));

const config = require("../../config");
const coreApi = require("../../services/coreApiClient");
const { handleDelivery } = require("../../handlers/deliveryHandler");
const botAlerts = require("../../lib/botAlerts");
const { handleStaffCommand } = require("../../handlers/staffCommands");

describe("messageHandler onMessage", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    handleStaffCommand.mockResolvedValue(false);
  });

  function groupOrderMsg(overrides = {}) {
    const groupId = "120363424985037911@g.us";
    return {
      body: "670111001\nAcide Glycolique\n5000\nAkwa",
      from: groupId,
      author: "185533997277186@lid",
      fromMe: false,
      reply: jest.fn().mockResolvedValue(undefined),
      getChat: jest.fn().mockRejectedValue(new Error("r")),
      getContact: jest.fn().mockRejectedValue(new Error("r")),
      id: { _serialized: `false_${groupId}_ABC`, remote: groupId },
      ...overrides,
    };
  }

  function clientStub(overrides = {}) {
    return {
      sendMessage: jest.fn().mockResolvedValue(undefined),
      // Local WA Store often throws opaque "r" — name comes from pupPage fallback
      getChatById: jest.fn().mockRejectedValue(new Error("r")),
      pupPage: {
        isClosed: () => false,
        evaluate: jest
          .fn()
          .mockResolvedValueOnce({ name: "Pharmacie Test", notes: ["meta"] })
          .mockResolvedValue(undefined), // sendSeen patch / other evaluates
      },
      ...overrides,
    };
  }

  it("does not crash when getChat fails and still calls handleDelivery for group order", async () => {
    const { onMessage } = require("../../handlers/messageHandler");
    coreApi.getClientByWhatsappGroup.mockResolvedValue({
      keycloakId: "kc-client-1",
      source: "api",
    });
    const msg = groupOrderMsg();
    const client = clientStub();

    await expect(onMessage(msg, client)).resolves.toBeUndefined();
    expect(handleDelivery).toHaveBeenCalledTimes(1);
    expect(handleDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        messageText: msg.body,
        linkedClient: expect.objectContaining({ keycloakId: "kc-client-1" }),
        whatsappGroupId: "120363424985037911@g.us",
        config,
      })
    );
    expect(botAlerts.notifyMessageError).not.toHaveBeenCalled();
  });

  it("sends welcome #link reply with id, name, stores, and credentials", async () => {
    const android =
      "https://play.google.com/store/apps/details?id=com.livsight.client";
    const ios = "https://apps.apple.com/fr/app/livsight/id6788786430";
    const prevAndroid = process.env.LIVSIGHT_ANDROID_STORE_URL;
    const prevIos = process.env.LIVSIGHT_IOS_STORE_URL;
    process.env.LIVSIGHT_ANDROID_STORE_URL = android;
    process.env.LIVSIGHT_IOS_STORE_URL = ios;

    try {
      const { onMessage } = require("../../handlers/messageHandler");
      const groupId = "120363424985037911@g.us";
      const msg = groupOrderMsg({ body: "#link", from: groupId });
      const client = clientStub();

      await onMessage(msg, client);

      expect(handleDelivery).not.toHaveBeenCalled();
      expect(client.sendMessage).toHaveBeenCalledTimes(1);
      const sent = client.sendMessage.mock.calls[0][1];
      expect(client.sendMessage.mock.calls[0][0]).toBe(groupId);
      expect(sent).toContain("Bienvenue chez LivSight");
      expect(sent).toContain(groupId);
      expect(sent).toContain("*PHARMACIE TEST*");
      expect(sent).not.toContain("Unnamed Group");
      expect(client.getChatById).toHaveBeenCalledWith(groupId);
      expect(client.pupPage.evaluate).toHaveBeenCalled();
      expect(sent).toMatch(/dashboard LivSight/i);
      expect(sent).toContain("*Android :*");
      expect(sent).toContain("*iPhone :*");
      expect(sent).toContain(android);
      expect(sent).toContain(ios);
      expect(sent).toMatch(/identifiants de connexion/i);
      expect(sent).toMatch(
        /N'hésitez pas à faire signe si vous avez des soucis pour installer l'application/i
      );
      expect(sent).not.toMatch(/📋 ID du groupe WhatsApp/);
    } finally {
      if (prevAndroid === undefined) delete process.env.LIVSIGHT_ANDROID_STORE_URL;
      else process.env.LIVSIGHT_ANDROID_STORE_URL = prevAndroid;
      if (prevIos === undefined) delete process.env.LIVSIGHT_IOS_STORE_URL;
      else process.env.LIVSIGHT_IOS_STORE_URL = prevIos;
    }
  });

  it("tells user to use the group when #link is sent in DM", async () => {
    const { onMessage } = require("../../handlers/messageHandler");
    const msg = {
      body: "#link",
      from: "27058294014021@lid",
      fromMe: false,
      reply: jest.fn().mockResolvedValue(undefined),
      getChat: jest.fn().mockRejectedValue(new Error("r")),
      id: { _serialized: "dm1" },
    };
    const client = clientStub();

    await onMessage(msg, client);

    expect(msg.reply).toHaveBeenCalledWith(
      expect.stringMatching(/groupe/i)
    );
    expect(client.sendMessage).not.toHaveBeenCalled();
    expect(handleDelivery).not.toHaveBeenCalled();
  });

  it("skips messages from the bot itself", async () => {
    const { onMessage } = require("../../handlers/messageHandler");
    const msg = groupOrderMsg({ fromMe: true });
    await onMessage(msg, clientStub());
    expect(handleDelivery).not.toHaveBeenCalled();
    expect(coreApi.getClientByWhatsappGroup).not.toHaveBeenCalled();
  });

  it("skips delivery and notifies when group is not linked (404)", async () => {
    const { onMessage } = require("../../handlers/messageHandler");
    coreApi.getClientByWhatsappGroup.mockResolvedValue(null);
    const msg = groupOrderMsg();

    await onMessage(msg, clientStub());

    expect(handleDelivery).not.toHaveBeenCalled();
    expect(botAlerts.notifyClientLookupFailed).toHaveBeenCalledWith(
      { status: 404 },
      expect.objectContaining({
        whatsappGroupId: "120363424985037911@g.us",
      })
    );
  });

  it("core mode: formulaire with lieu de collecte still goes to handleDelivery (no status short-circuit)", async () => {
    const { isStatusUpdate } = require("../../statusParser");
    const formulaire = [
      "FORMULAIRE DE LIVRAISON CLIENT",
      "",
      "1.Nature du colis : un pastèque",
      "",
      "2-Date ,Heure et lieu de collecte:",
      "",
      "3-heure et Lieu de livraison: titi garage à 16h",
      "",
      "4-Nom et numéro du client : Dominique 692680934",
      "",
      "5 - somme à récupérer :5000 f",
    ].join("\n");

    expect(isStatusUpdate(formulaire)).toBe(false); // "lieu de collecte" is not a status

    const { onMessage } = require("../../handlers/messageHandler");
    coreApi.getClientByWhatsappGroup.mockResolvedValue({
      keycloakId: "kc-client-1",
      source: "api",
    });
    const msg = groupOrderMsg({ body: formulaire });

    await onMessage(msg, clientStub());

    expect(handleDelivery).toHaveBeenCalledTimes(1);
    expect(handleDelivery).toHaveBeenCalledWith(
      expect.objectContaining({ messageText: formulaire })
    );
  });

  it("runs the #link puppeteer send inside the send lock and falls back without deadlock", async () => {
    const {
      installSendLock,
      getSendLockDepth,
    } = require("../../lib/waSendLock");
    const { onMessage } = require("../../handlers/messageHandler");
    const groupId = "120363424985037911@g.us";
    const msg = groupOrderMsg({ body: "#link", from: groupId });

    // Method 1 (client.sendMessage) fails, Method 2 (puppeteer) fails,
    // Method 3 (client.sendMessage again) succeeds.
    const rawSend = jest
      .fn()
      .mockRejectedValueOnce(new Error("markedUnread"))
      .mockResolvedValue(undefined);
    let depthDuringPuppeteerSend = null;
    const evaluate = jest.fn(async (_fn, ...args) => {
      if (args.length === 2) {
        depthDuringPuppeteerSend = getSendLockDepth();
        return { success: false, error: "WWebJS.sendMessage not available" };
      }
      if (args.length === 1) return { name: "Pharmacie Test", notes: [] };
      return undefined;
    });
    const client = clientStub({
      sendMessage: rawSend,
      pupPage: { isClosed: () => false, evaluate },
    });
    installSendLock(client);

    await expect(onMessage(msg, client)).resolves.toBeUndefined();

    expect(depthDuringPuppeteerSend).toBe(1);
    expect(rawSend).toHaveBeenCalledTimes(2);
    expect(getSendLockDepth()).toBe(0);
  });

  it("does not send the #link reply to a group that is off the allowlist", async () => {
    const prevAllow = process.env.WA_SEND_GROUP_ALLOWLIST;
    process.env.WA_SEND_GROUP_ALLOWLIST = "111@g.us";
    try {
      const { onMessage } = require("../../handlers/messageHandler");
      const groupId = "120363424985037911@g.us";
      const msg = groupOrderMsg({ body: "#link", from: groupId });
      const evaluate = jest.fn().mockResolvedValue(undefined);
      const client = clientStub({
        pupPage: { isClosed: () => false, evaluate },
      });

      await expect(onMessage(msg, client)).resolves.toBeUndefined();

      expect(client.sendMessage).not.toHaveBeenCalled();
      // No puppeteer send (the 2-argument evaluate) either.
      expect(
        evaluate.mock.calls.some((call) => call.length === 3)
      ).toBe(false);
    } finally {
      if (prevAllow === undefined) delete process.env.WA_SEND_GROUP_ALLOWLIST;
      else process.env.WA_SEND_GROUP_ALLOWLIST = prevAllow;
    }
  });

  describe("GROUP_ID scope (staging on a shared number)", () => {
    const TARGET = "120363432971295471@g.us";
    const OTHER = "120363424985037911@g.us";
    let logSpy;

    beforeEach(() => {
      config.GROUP_ID = TARGET;
      logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
      jest.spyOn(console, "warn").mockImplementation(() => {});
    });

    afterEach(() => {
      config.GROUP_ID = null;
      jest.restoreAllMocks();
    });

    const logged = () => logSpy.mock.calls.map((c) => c.join(" ")).join("\n");

    it("drops another group silently: nothing logged, nothing processed", async () => {
      const { onMessage } = require("../../handlers/messageHandler");
      const msg = groupOrderMsg({ body: "texte prive du marchand", from: OTHER });

      await onMessage(msg, clientStub());

      expect(logged()).not.toContain("texte prive du marchand");
      expect(logged()).not.toContain("MESSAGE EVENT FIRED");
      expect(coreApi.getClientByWhatsappGroup).not.toHaveBeenCalled();
      expect(handleDelivery).not.toHaveBeenCalled();
      expect(handleStaffCommand).not.toHaveBeenCalled();
    });

    it("drops the status feed silently", async () => {
      const { onMessage } = require("../../handlers/messageHandler");
      const msg = groupOrderMsg({
        body: "statut d'un contact",
        from: "status@broadcast",
        author: "232293658574974@lid",
      });

      await onMessage(msg, clientStub());

      expect(logged()).not.toContain("statut d'un contact");
      expect(handleDelivery).not.toHaveBeenCalled();
    });

    it("drops the owner's own messages typed in another group", async () => {
      const { onMessage } = require("../../handlers/messageHandler");
      const msg = groupOrderMsg({
        body: "message de moi dans un groupe prod",
        fromMe: true,
        from: "51360007479408@lid",
        to: OTHER,
      });

      await onMessage(msg, clientStub());

      expect(logged()).not.toContain("message de moi dans un groupe prod");
    });

    it("hides the text of a private chat", async () => {
      const { onMessage } = require("../../handlers/messageHandler");
      const msg = {
        body: "message prive en DM",
        from: "237692893739@c.us",
        fromMe: false,
        reply: jest.fn().mockResolvedValue(undefined),
        getChat: jest.fn().mockRejectedValue(new Error("r")),
        id: { _serialized: "false_237692893739@c.us_ABC", remote: "237692893739@c.us" },
      };

      await onMessage(msg, clientStub());

      expect(logged()).not.toContain("message prive en DM");
      expect(logged()).toContain("MESSAGE EVENT FIRED");
    });

    it("still answers #link in another group (how a group id is found)", async () => {
      const { onMessage } = require("../../handlers/messageHandler");
      const msg = groupOrderMsg({ body: "#link", from: OTHER });

      await onMessage(msg, clientStub());

      expect(logged()).toContain("#link detected");
      expect(handleDelivery).not.toHaveBeenCalled();
    });

    it("processes the configured group and still logs its text", async () => {
      const { onMessage } = require("../../handlers/messageHandler");
      coreApi.getClientByWhatsappGroup.mockResolvedValue({
        keycloakId: "kc-client-1",
        source: "api",
      });
      const msg = groupOrderMsg({
        body: "670111001\nAcide Glycolique\n5000\nAkwa",
        from: TARGET,
        id: { _serialized: `false_${TARGET}_ABC`, remote: TARGET },
      });

      await onMessage(msg, clientStub());

      expect(handleDelivery).toHaveBeenCalledTimes(1);
      expect(logged()).toContain("Acide Glycolique");
    });

    it("without GROUP_ID every group is processed as before", async () => {
      config.GROUP_ID = null;
      const { onMessage } = require("../../handlers/messageHandler");
      coreApi.getClientByWhatsappGroup.mockResolvedValue({
        keycloakId: "kc-client-1",
        source: "api",
      });

      await onMessage(groupOrderMsg({ from: OTHER }), clientStub());

      expect(handleDelivery).toHaveBeenCalledTimes(1);
    });
  });
});
