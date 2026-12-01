"use strict";

/**
 * Non-production group allowlist for WhatsApp sends (LIV-221).
 *
 * WA_SEND_GROUP_ALLOWLIST is a comma-separated list of group ids (@g.us).
 * Empty or unset: no restriction (production). When set, every send to a
 * group that is not listed is refused — backend-requested and bot-originated
 * alike — so a staging bot cannot message a stranger group.
 * Direct messages (@c.us, @lid) are never filtered.
 */

const GROUP_SUFFIX = "@g.us";

class GroupNotAllowedError extends Error {
  constructor(groupId) {
    super(`Group ${groupId} is not on WA_SEND_GROUP_ALLOWLIST`);
    this.name = "GroupNotAllowedError";
    this.code = "group_not_allowed";
    this.groupId = groupId;
  }
}

/** @returns {Set<string> | null} null when there is no restriction */
function getGroupAllowlist() {
  const ids = String(process.env.WA_SEND_GROUP_ALLOWLIST || "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  return ids.length > 0 ? new Set(ids) : null;
}

function chatIdString(chatId) {
  if (typeof chatId === "string") return chatId.trim();
  if (chatId && typeof chatId._serialized === "string") {
    return chatId._serialized.trim();
  }
  return null;
}

/**
 * @param {unknown} chatId WhatsApp chat id (string or Wid-like object)
 * @returns {boolean} false only for a group that is off a configured allowlist
 */
function isGroupSendAllowed(chatId) {
  const id = chatIdString(chatId);
  if (!id || !id.endsWith(GROUP_SUFFIX)) return true;
  const allowlist = getGroupAllowlist();
  if (!allowlist) return true;
  return allowlist.has(id);
}

/** @throws {GroupNotAllowedError} */
function assertGroupSendAllowed(chatId) {
  if (!isGroupSendAllowed(chatId)) {
    throw new GroupNotAllowedError(chatIdString(chatId));
  }
}

module.exports = {
  GroupNotAllowedError,
  getGroupAllowlist,
  isGroupSendAllowed,
  assertGroupSendAllowed,
};
