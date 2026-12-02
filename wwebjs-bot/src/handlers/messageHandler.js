"use strict";

const config = require("../config");
const { parseStatusUpdate, isStatusUpdate } = require("../statusParser");
const {
  findDeliveryByMessageId,
  findDeliveryByPhoneForUpdate,
} = require("../db");
const { getGroup } = require("../utils/group-manager");
const coreApi = require("../services/coreApiClient");
const botAlerts = require("../lib/botAlerts");
const { logStructuredError } = require("../lib/formatApiError");
const { handleStatusUpdate } = require("./statusUpdateHandler");
const { handleDelivery } = require("./deliveryHandler");
const { handleStaffCommand } = require("./staffCommands");
const botLogger = require("../lib/botLogger");
const { withSendLock } = require("../lib/waSendLock");
const { isGroupSendAllowed } = require("../lib/waSendAllowlist");
const {
  buildLinkWelcomeMessage,
  resolveStoreUrlsFromEnv,
} = require("../lib/linkWelcomeMessage");

/**
 * Main entry point for every incoming WhatsApp message.
 * Handles: group filtering, #link command, reply detection, status routing, delivery routing.
 *
 * @param {object} msg    - WhatsApp message object
 * @param {object} client - WhatsApp client
 */
/**
 * Resolve chat metadata without crashing when WhatsApp Store/getChat fails
 * (opaque "r" errors, LID sync, authenticated-fallback race).
 */
async function resolveChatContext(msg) {
  const fallbackId = msg.from || msg.to || "";
  try {
    const chat = await msg.getChat();
    const chatId = chat?.id?._serialized || fallbackId;
    return {
      chat,
      chatId,
      isGroupChat: chat?.isGroup === true || String(chatId).endsWith("@g.us"),
      groupName: chat?.name || "Unnamed Group",
      getChatFailed: false,
    };
  } catch (err) {
    const chatId = String(fallbackId);
    console.warn(
      `   ⚠️  getChat() failed (${err.message || err}) — falling back to msg.from=${chatId || "N/A"}`
    );
    return {
      chat: null,
      chatId,
      isGroupChat: chatId.endsWith("@g.us"),
      groupName: "Unnamed Group",
      getChatFailed: true,
    };
  }
}

function isLikelyGroupMessage(msg, chat, chatId) {
  if (chat?.isGroup === true) return true;
  const ids = [chatId, msg.from, msg.to, msg.id?.remote]
    .filter(Boolean)
    .map(String);
  if (ids.some((id) => id.includes("@g.us"))) return true;
  // Group messages include the participant; DMs typically do not
  if (msg.author) return true;
  return false;
}

function resolveWhatsappGroupId(msg, chat, chatId) {
  const candidates = [
    chat?.id?._serialized,
    chatId,
    msg.id?.remote,
    msg.from,
  ]
    .filter(Boolean)
    .map(String);
  return candidates.find((id) => id.endsWith("@g.us")) || candidates[0] || "";
}

/**
 * When GROUP_ID is set (staging on a shared phone number) the bot looks at one group only.
 * WhatsApp still delivers every chat of the linked number, so the other groups and the
 * status feed are dropped before anything is logged or processed.
 * "#link" stays allowed in any group: it is how a group id is discovered.
 */
function isOutsideConfiguredGroup(msg) {
  const target = config.GROUP_ID;
  if (!target) return false;
  const chat = String((msg.fromMe ? msg.to : msg.from) || "");
  const isStatus = chat === "status@broadcast";
  const isOtherGroup = chat.endsWith("@g.us") && chat !== target;
  if (!isStatus && !isOtherGroup) return false;
  const text = String(msg.body || "").trim().toLowerCase();
  return !(isOtherGroup && (text === "#link" || text === "link"));
}

async function onMessage(msg, client) {
  try {
    if (isOutsideConfiguredGroup(msg)) return;

    const messageText = msg.body || "";
    // With GROUP_ID set, never write the text of a chat that is not the configured group.
    const loggable = !config.GROUP_ID || String(msg.from) === config.GROUP_ID;
    const preview = loggable
      ? messageText.substring(0, 80).replace(/\n/g, " ")
      : "(hidden: outside GROUP_ID)";
    console.log(
      `🔔 MESSAGE EVENT FIRED from=${msg.from || "?"} author=${msg.author || "n/a"} body="${preview}"`
    );

    if (msg.fromMe) {
      console.log("   ⏭️  Skipped: Message from bot itself\n");
      return;
    }

    const normalizedText = messageText.trim().toLowerCase();

    // Staff cmds first — do not depend on getChat() (breaks with LID / Store bugs)
    const earlyChatId = msg.from || "";
    const earlyIsGroup = isLikelyGroupMessage(msg, null, earlyChatId);
    if (
      await handleStaffCommand(msg, client, {
        chatId: earlyChatId,
        isGroupChat: earlyIsGroup,
      })
    ) {
      return;
    }

    const { chat, chatId, isGroupChat, groupName, getChatFailed } =
      await resolveChatContext(msg);

    const treatedAsGroup =
      isGroupChat || isLikelyGroupMessage(msg, chat, chatId);

    botLogger.verboseConsole("\n🔍 DEBUG - Raw message received:");
    botLogger.verboseConsole(
      "   isGroup:",
      chat?.isGroup,
      "→ treated as group:",
      treatedAsGroup,
      getChatFailed ? "(getChat fallback)" : ""
    );
    botLogger.verboseConsole("   groupId:", chatId || "N/A");
    botLogger.verboseConsole("   msg.from:", msg.from || "N/A");
    botLogger.verboseConsole("   msg.author:", msg.author || "N/A");
    botLogger.verboseConsole("   targetGroupId:", config.GROUP_ID);
    botLogger.verboseConsole("   message length:", messageText.length);
    botLogger.verboseConsole("   message preview:", messageText.substring(0, 150));

    // ── #link (group only; always logged even if getChat fails / LID) ──
    if (normalizedText === "#link" || normalizedText === "link") {
      console.log(
        `   🔗 #link detected treatedAsGroup=${treatedAsGroup} from=${msg.from} chatId=${chatId}`
      );
      if (!treatedAsGroup) {
        await msg.reply(
          "Envoie #link dans le *groupe* WhatsApp du client (pas en message privé)."
        );
        return;
      }
      const whatsappGroupId = resolveWhatsappGroupId(msg, chat, chatId);
      await sendLinkMessage(client, whatsappGroupId, groupName);
      return;
    }

    if (!treatedAsGroup) {
      botLogger.verboseConsole("   ⏭️  Skipped: Not a group message\n");
      return;
    }

    const whatsappGroupId = resolveWhatsappGroupId(msg, chat, chatId);
    const targetGroupId = config.GROUP_ID;

    // ── Group filter ────────────────────────────────────────────────────
    if (targetGroupId && whatsappGroupId !== targetGroupId) {
      console.log("   ⏭️  Skipped: Different group (GROUP_ID is configured)\n");
      return;
    }

    console.log("   ✅ Processing: Group message detected!\n");

    // ── Reply detection (legacy DB only) ────────────────────────────────
    let quotedMessage = null;
    let deliveryFromReply = null;
    if (!config.USE_CORE_API) {
      try {
        if (msg.hasQuotedMsg) {
        quotedMessage = await msg.getQuotedMessage();
        console.log("   💬 This is a REPLY to a previous message");

        const quotedIdSerialized = quotedMessage.id?._serialized;
        const quotedIdRemote = quotedMessage.id?.remote;
        const quotedIdId = quotedMessage.id?.id;

        console.log(`   📎 Quoted message ID (_serialized): ${quotedIdSerialized}`);
        console.log(`   📎 Quoted message ID (remote): ${quotedIdRemote}`);
        console.log(`   📎 Quoted message ID (id): ${quotedIdId}`);

        if (quotedIdSerialized) {
          deliveryFromReply = await findDeliveryByMessageId(quotedIdSerialized);
        }
        if (!deliveryFromReply && quotedIdRemote) {
          deliveryFromReply = await findDeliveryByMessageId(quotedIdRemote);
        }
        if (!deliveryFromReply && quotedIdId) {
          deliveryFromReply = await findDeliveryByMessageId(quotedIdId);
        }
        if (!deliveryFromReply && quotedIdSerialized) {
          const parts = quotedIdSerialized.split("_");
          const lastPart = parts[parts.length - 1];
          deliveryFromReply = await findDeliveryByMessageId(lastPart);
        }

        if (deliveryFromReply) {
          console.log(`   ✅ Found delivery #${deliveryFromReply.id} linked to quoted message`);
        } else {
          console.log(`   ⚠️  No delivery found for quoted message ID`);
        }
      }
    } catch (replyError) {
      console.log("   ℹ️  Not a reply or couldn't get quoted message");
      console.log(`   ⚠️  Error details: ${replyError.message}`);
    }
    }

    // ── Group / client resolution ───────────────────────────────────────
    let group = null;
    let agencyId = null;
    let linkedClient = null;

    if (config.USE_CORE_API) {
      try {
        linkedClient = await coreApi.getClientByWhatsappGroup(whatsappGroupId);
        if (!linkedClient) {
          console.log(`   ⏭️  Skipped: No client linked to WhatsApp group (silent)`);
          botAlerts.notifyClientLookupFailed(
            { status: 404 },
            { groupName, whatsappGroupId }
          );
          return;
        }
        console.log(
          `   📋 Linked client keycloakId: ${linkedClient.keycloakId} (${linkedClient.source})`
        );
      } catch (lookupErr) {
        logStructuredError("Core API client lookup failed", lookupErr);
        if (lookupErr.status !== 401 && lookupErr.status !== 403) {
          botAlerts.notifyClientLookupFailed(lookupErr, {
            groupName,
            whatsappGroupId,
          });
        }
        return;
      }
    } else {
      try {
        group = await getGroup(whatsappGroupId);
        if (!group) {
          console.log(`   ⏭️  Skipped: Group not registered in database`);
          return;
        }
        agencyId = group.agency_id;
        console.log(`   📋 Group: ${group.name} (DB ID: ${group.id}, Agency: ${agencyId})`);
      } catch (groupError) {
        console.error(`   ⚠️  Error checking group: ${groupError.message}`);
        return;
      }
    }

    // ── Contact info ────────────────────────────────────────────────────
    let contactName = "Unknown";
    try {
      const contact = await msg.getContact();
      contactName = contact.pushname || contact.name || msg.from || "Unknown";
    } catch {
      contactName = msg.notifyName || msg.from || "Unknown";
    }

    console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
    console.log("📨 Message from Target Group:");
    console.log("   Group Name:", chat?.name || groupName);
    console.log("   From:", contactName);
    console.log("   Full Message:", messageText);
    console.log("   Message Length:", messageText.length);

    // ── Status update path (legacy DB only; not used in core mode) ──────
    // Core mode: statuses are not done via WhatsApp. Do not short-circuit —
    // keywords like "collecte" in delivery forms would otherwise block AI/create.
    const isStatus = isStatusUpdate(messageText) || deliveryFromReply;
    if (isStatus && !config.USE_CORE_API) {
      console.log("   🔄 Detected as STATUS UPDATE");

      let delivery = deliveryFromReply;
      let statusData = null;

      if (!delivery) {
        statusData = parseStatusUpdate(messageText);
        console.log("   📊 Status data:", JSON.stringify(statusData, null, 2));
        if (statusData && statusData.phone) {
          delivery = await findDeliveryByPhoneForUpdate(statusData.phone);
        }
      } else {
        statusData = parseStatusUpdate(messageText, true);
        console.log("   📊 Status data from reply:", JSON.stringify(statusData, null, 2));
      }

      await handleStatusUpdate({
        delivery,
        statusData,
        agencyId,
        contactName,
        deliveryFromReply,
        quotedMessage,
      });

      console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n");
      return;
    }

    // ── New delivery path ───────────────────────────────────────────────
    await handleDelivery({
      messageText,
      msg,
      group,
      agencyId,
      linkedClient,
      client,
      config,
      whatsappGroupId,
    });

    console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n");
  } catch (error) {
    console.error("⚠️  Error processing message:", error.message || error);
    if (error?.stack) {
      console.error(error.stack);
    }
    console.log("   Message from:", msg.from || "Unknown");
    console.log("   Message preview:", (msg.body || "").substring(0, 50) + "\n");
    botAlerts.notifyMessageError(error, msg.from);
  }
}

/**
 * Read group title via WA Web modules when Client.getChat / getChatById throw "r".
 * Prefer GroupMetadata.subject (queryAndUpdate) — do not call WWebJS.getChat (same failure).
 */
async function fetchGroupNameViaStore(client, whatsappGroupId) {
  const page = client?.pupPage;
  if (!page || typeof page.evaluate !== "function" || page.isClosed?.()) {
    return null;
  }
  try {
    const result = await page.evaluate(async (groupId) => {
      const clean = (v) => {
        const s = v == null ? "" : String(v).trim();
        return s || null;
      };
      const notes = [];

      try {
        const widFactory = window.require("WAWebWidFactory");
        const collections = window.require("WAWebCollections");
        const wid = widFactory.createWid(groupId);

        try {
          await window
            .require("WAWebGroupQueryJob")
            .queryAndUpdateGroupMetadataById({ id: groupId });
          notes.push("metaQueried");
        } catch (e) {
          notes.push(`metaQueryFail:${e?.message || e}`);
        }

        const metaCol =
          collections.GroupMetadata ||
          collections.WAWebGroupMetadataCollection;
        const meta =
          metaCol?.get?.(wid) ||
          metaCol?.assertGet?.(wid) ||
          metaCol?.find?.(wid) ||
          null;
        const fromMeta = clean(
          meta?.subject || meta?.name || meta?.formattedTitle
        );
        if (fromMeta) return { name: fromMeta, notes };

        const chat = collections.Chat?.get?.(wid) || null;
        const fromChat = clean(
          chat?.formattedTitle ||
            chat?.name ||
            chat?.groupMetadata?.subject ||
            chat?.groupMetadata?.name
        );
        if (fromChat) return { name: fromChat, notes: [...notes, "fromChatGet"] };

        notes.push("noNameInCollections");
        return { name: null, notes };
      } catch (e) {
        return { name: null, notes: [`fatal:${e?.message || e}`] };
      }
    }, whatsappGroupId);

    const name = result?.name && String(result.name).trim();
    if (name) {
      console.log(`   ✅ #link group name via Store: ${name}`);
      return name;
    }
    console.log(
      `   ⚠️  Store group name empty (${(result?.notes || []).join(", ") || "no notes"})`
    );
    return null;
  } catch (err) {
    console.log(
      `   ⚠️  Store group name lookup failed: ${err.message || err}`
    );
    return null;
  }
}

/**
 * Prefer a real WhatsApp group title when getChat() fell back to "Unnamed Group".
 */
async function resolveLinkGroupName(client, whatsappGroupId, fallbackName) {
  const fallback = String(fallbackName || "").trim();
  const isPlaceholder =
    !fallback || fallback === "Unnamed Group" || fallback === "—";
  if (!isPlaceholder) return fallback;

  try {
    if (typeof client?.getChatById === "function") {
      const chat = await client.getChatById(whatsappGroupId);
      const name = String(chat?.name || "").trim();
      if (name) return name;
    }
  } catch (err) {
    console.log(
      `   ⚠️  getChatById for #link group name failed: ${err.message || err}`
    );
  }

  const fromStore = await fetchGroupNameViaStore(client, whatsappGroupId);
  if (fromStore) return fromStore;

  return fallback || "Unnamed Group";
}

/**
 * Send the #link welcome reply (group name + ID + onboarding) via 3-method fallback.
 */
async function sendLinkMessage(client, whatsappGroupId, groupName) {
  if (!isGroupSendAllowed(whatsappGroupId)) {
    console.log(
      `   ⏭️  #link reply skipped: group ${whatsappGroupId} is not on the send allowlist (WA_SEND_GROUP_ALLOWLIST)`
    );
    return;
  }
  const resolvedName = await resolveLinkGroupName(
    client,
    whatsappGroupId,
    groupName
  );
  const { androidUrl, iosUrl } = resolveStoreUrlsFromEnv();
  const text = buildLinkWelcomeMessage({
    groupName: resolvedName,
    groupId: whatsappGroupId,
    androidUrl,
    iosUrl,
  });

  let messageSent = false;

  // Method 1: Patch sendSeen() temporarily to bypass markedUnread error
  try {
    const page = client.pupPage;
    if (!page || page.isClosed()) throw new Error("Puppeteer page not available");

    await page.evaluate(() => {
      if (window.WWebJS?.sendSeen) {
        window._originalSendSeen = window.WWebJS.sendSeen;
        window.WWebJS.sendSeen = async () => Promise.resolve();
      }
    });
    try {
      await client.sendMessage(whatsappGroupId, text);
      messageSent = true;
      console.log(`   ✅ Group ID sent successfully`);
    } finally {
      await page.evaluate(() => {
        if (window._originalSendSeen) {
          window.WWebJS.sendSeen = window._originalSendSeen;
          delete window._originalSendSeen;
        }
      });
    }
  } catch (err1) {
    console.log(`   ⚠️  Method 1 failed: ${err1.message}`);

    // Method 2: WWebJS.sendMessage via Puppeteer
    try {
      const page = client.pupPage;
      if (!page || page.isClosed()) throw new Error("Puppeteer page not available");

      // Lock only this page.evaluate send. Methods 1 and 3 use
      // client.sendMessage, which takes the (non-reentrant) lock itself.
      const result = await withSendLock(() =>
        page.evaluate(
          async (groupId, msg) => {
            try {
              if (window.WWebJS?.sendMessage) {
                await window.WWebJS.sendMessage(groupId, msg);
                return { success: true };
              }
              throw new Error("WWebJS.sendMessage not available");
            } catch (e) {
              return { success: false, error: e.message };
            }
          },
          whatsappGroupId,
          text
        )
      );

      if (!result.success) throw new Error(result.error);
      messageSent = true;
      console.log(`   ✅ Group ID sent via WWebJS.sendMessage`);
    } catch (err2) {
      console.log(`   ⚠️  Method 2 failed: ${err2.message}`);

      // Method 3: Standard method, ignore markedUnread
      try {
        await client.sendMessage(whatsappGroupId, text);
        messageSent = true;
        console.log(`   ✅ Group ID sent (standard method)`);
      } catch (err3) {
        if (err3.message?.includes("markedUnread")) {
          messageSent = true; // message was likely sent despite the error
          console.log(`   ⚠️  markedUnread error — message likely sent`);
        } else {
          console.error(`   ❌ All send methods failed: ${err3.message}`);
        }
      }
    }
  }

  if (!messageSent) {
    console.error(`   ❌ Failed to send group ID message`);
  }
}

module.exports = { onMessage };
