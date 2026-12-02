"use strict";

const {
  patchProcessMediaDataInPage,
  installMediaSendPatch,
  isMediaSend,
} = require("../../lib/waMediaSendPatch");

describe("waMediaSendPatch", () => {
  describe("patchProcessMediaDataInPage (runs inside the WhatsApp page)", () => {
    afterEach(() => {
      delete global.window;
    });

    function fakeWindow(processMediaData) {
      global.window = { WWebJS: { processMediaData } };
      return global.window;
    }

    it("hides __x_id from a spread of the media data but keeps it readable", async () => {
      const win = fakeWindow(async () => ({
        __x_id: "media-internal-id",
        mimetype: "application/pdf",
        filehash: "abc",
      }));

      expect(patchProcessMediaDataInPage()).toEqual({ ok: true, patched: true });

      const mediaOptions = await win.WWebJS.processMediaData({}, {});
      // What the library does: { id: newMsgKey, ...mediaOptions }
      const message = { id: "real-message-key", ...mediaOptions };

      expect(message.id).toBe("real-message-key");
      expect("__x_id" in message).toBe(false);
      expect(message.mimetype).toBe("application/pdf");
      expect(message.filehash).toBe("abc");
      expect(mediaOptions.__x_id).toBe("media-internal-id");
    });

    it("passes arguments through and keeps later writes on the media data working", async () => {
      const inner = jest.fn(async () => ({ __x_id: "x", preview: "p" }));
      const win = fakeWindow(inner);
      patchProcessMediaDataInPage();

      const info = { data: "AAAA" };
      const opts = { forceDocument: true };
      const mediaOptions = await win.WWebJS.processMediaData(info, opts);
      mediaOptions.caption = "hello";
      mediaOptions.isViewOnce = false;

      expect(inner).toHaveBeenCalledWith(info, opts);
      expect({ ...mediaOptions }).toEqual({
        preview: "p",
        caption: "hello",
        isViewOnce: false,
      });
    });

    it("is idempotent: a second call does not wrap again", async () => {
      const inner = jest.fn(async () => ({ __x_id: "x" }));
      const win = fakeWindow(inner);

      patchProcessMediaDataInPage();
      const once = win.WWebJS.processMediaData;
      expect(patchProcessMediaDataInPage()).toEqual({ ok: true, patched: false });

      expect(win.WWebJS.processMediaData).toBe(once);
      await win.WWebJS.processMediaData({}, {});
      expect(inner).toHaveBeenCalledTimes(1);
    });

    it("leaves media data without __x_id untouched", async () => {
      const data = { mimetype: "image/png" };
      const win = fakeWindow(async () => data);
      patchProcessMediaDataInPage();

      const result = await win.WWebJS.processMediaData({}, {});
      expect(result).toBe(data);
      expect({ ...result }).toEqual({ mimetype: "image/png" });
    });

    it("does not break the send when __x_id cannot be redefined", async () => {
      const data = {};
      Object.defineProperty(data, "__x_id", {
        value: "locked",
        enumerable: true,
        configurable: false,
      });
      const win = fakeWindow(async () => data);
      patchProcessMediaDataInPage();

      await expect(win.WWebJS.processMediaData({}, {})).resolves.toBe(data);
    });

    it("reports when the library helpers are not loaded yet", () => {
      global.window = {};
      expect(patchProcessMediaDataInPage()).toEqual({
        ok: false,
        reason: "no_process_media_data",
      });
    });
  });

  describe("isMediaSend", () => {
    const { MessageMedia } = require("whatsapp-web.js");
    const media = new MessageMedia("application/pdf", "AAAA", "a.pdf");

    it("is true for MessageMedia content or options.media", () => {
      expect(isMediaSend(media, {})).toBe(true);
      expect(isMediaSend("caption", { media })).toBe(true);
    });

    it("is false for text", () => {
      expect(isMediaSend("hello", {})).toBe(false);
      expect(isMediaSend("hello", undefined)).toBe(false);
    });
  });

  describe("installMediaSendPatch", () => {
    const { MessageMedia } = require("whatsapp-web.js");
    const media = new MessageMedia("application/pdf", "AAAA", "a.pdf");

    function makeClient(evaluate) {
      const order = [];
      const original = jest.fn(async () => {
        order.push("send");
        return "sent";
      });
      const client = {
        sendMessage: original,
        pupPage: {
          isClosed: () => false,
          evaluate: jest.fn(async (...args) => {
            order.push("patch");
            return evaluate ? evaluate(...args) : { ok: true, patched: true };
          }),
        },
      };
      return { client, original, order };
    }

    it("applies the page patch before a media send", async () => {
      const { client, original, order } = makeClient();
      installMediaSendPatch(client);

      await expect(
        client.sendMessage("1@g.us", media, { caption: "c" })
      ).resolves.toBe("sent");

      expect(client.pupPage.evaluate).toHaveBeenCalledWith(
        patchProcessMediaDataInPage
      );
      expect(order).toEqual(["patch", "send"]);
      expect(original).toHaveBeenCalledWith("1@g.us", media, { caption: "c" });
    });

    it("does not touch the page for a text send", async () => {
      const { client, original } = makeClient();
      installMediaSendPatch(client);

      await client.sendMessage("1@g.us", "hello");

      expect(client.pupPage.evaluate).not.toHaveBeenCalled();
      expect(original).toHaveBeenCalledWith("1@g.us", "hello");
    });

    it("still sends when the page patch throws", async () => {
      const { client, original } = makeClient(() => {
        throw new Error("Execution context was destroyed");
      });
      jest.spyOn(console, "log").mockImplementation(() => {});
      installMediaSendPatch(client);

      await expect(client.sendMessage("1@g.us", media)).resolves.toBe("sent");
      expect(original).toHaveBeenCalledTimes(1);
      jest.restoreAllMocks();
    });

    it("still sends when there is no usable page", async () => {
      const original = jest.fn().mockResolvedValue("sent");
      const client = { sendMessage: original };
      installMediaSendPatch(client);

      await expect(client.sendMessage("1@g.us", media)).resolves.toBe("sent");
    });

    it("does not wrap twice", async () => {
      const { client, original } = makeClient();
      installMediaSendPatch(client);
      const wrapped = client.sendMessage;
      installMediaSendPatch(client);

      expect(client.sendMessage).toBe(wrapped);
      await client.sendMessage("1@g.us", media);
      expect(client.pupPage.evaluate).toHaveBeenCalledTimes(1);
      expect(original).toHaveBeenCalledTimes(1);
    });

    it("works under the send lock: patch and send both run inside one lock hold", async () => {
      const { installSendLock, getSendLockDepth } = require("../../lib/waSendLock");
      let depthDuringPatch = null;
      const { client, original } = makeClient(() => {
        depthDuringPatch = getSendLockDepth();
        return { ok: true, patched: true };
      });
      installMediaSendPatch(client);
      installSendLock(client);

      await expect(client.sendMessage("1@g.us", media)).resolves.toBe("sent");

      expect(depthDuringPatch).toBe(1);
      expect(original).toHaveBeenCalledTimes(1);
      expect(getSendLockDepth()).toBe(0);
    });
  });
});
