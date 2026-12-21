/* global messenger */

const BRIDGE_URL = "http://127.0.0.1:43127";
const POLL_INTERVAL_MS = 1000;
const MAX_MESSAGES = 20;
const MAX_BODY_CHARS = 12000;

const recentMessages = new Map();
const pendingProposals = new Map();
let polling = false;

function safeText(value) {
  return typeof value === "string" ? value : String(value ?? "");
}

async function requestHeaders() {
  const saved = await messenger.storage.local.get("bridgeToken");
  const token = typeof saved.bridgeToken === "string" ? saved.bridgeToken.trim() : "";
  if (token.length < 12) throw new Error("Set a bridge token in the add-on options first");
  return {
    "Content-Type": "application/json",
    "Authorization": `Bearer ${token}`,
  };
}

async function listFolders() {
  const accounts = await messenger.accounts.list(true);
  const result = [];

  function visit(folder, accountName, parentPath) {
    const name = safeText(folder.name);
    const path = parentPath ? `${parentPath}/${name}` : name;
    result.push({
      id: folder.id,
      account: accountName,
      name,
      path,
      specialUse: folder.specialUse || null,
    });
    for (const child of folder.subFolders || []) {
      visit(child, accountName, path);
    }
  }

  for (const account of accounts) {
    for (const folder of account.folders || []) {
      visit(folder, safeText(account.name), "");
    }
  }
  return result;
}

async function listTags() {
  return (await messenger.messages.tags.list()).map((tag) => ({
    key: tag.key,
    name: tag.tag,
    color: tag.color,
  }));
}

function messageSummary(message, folderId) {
  const summary = {
    id: message.id,
    folderId,
    headerMessageId: safeText(message.headerMessageId),
    from: safeText(message.author),
    to: (message.recipients || []).map(safeText),
    subject: safeText(message.subject),
    date: Number(message.date) || 0,
    read: Boolean(message.read),
    tags: Array.isArray(message.tags) ? message.tags : [],
  };
  recentMessages.set(String(message.id), summary);
  return summary;
}

async function listMessages(args) {
  const folderId = safeText(args.folder_id);
  const limit = Math.max(1, Math.min(MAX_MESSAGES, Number(args.limit) || 10));
  if (!folderId) throw new Error("folder_id is required");

  recentMessages.clear();
  const page = await messenger.messages.list(folderId, {
    sortType: "date",
    sortOrder: "descending",
  });
  const messages = Array.isArray(page) ? page : (page.messages || []);
  const summaries = messages
    .slice()
    .sort((a, b) => (Number(b.date) || 0) - (Number(a.date) || 0))
    .slice(0, limit)
    .map((message) => messageSummary(message, folderId));

  if (!Array.isArray(page) && page.id) {
    try {
      await messenger.messages.abortList(page.id);
    } catch (_) {
      // The first page is enough for this bounded tool call.
    }
  }
  return summaries;
}

async function readMessages(args) {
  const ids = Array.isArray(args.message_ids) ? args.message_ids : [];
  if (ids.length < 1 || ids.length > 10) {
    throw new Error("message_ids must contain between 1 and 10 IDs");
  }

  return Promise.all(ids.map(async (id) => {
    const summary = recentMessages.get(String(id));
    if (!summary) {
      return { id, error: "Message was not listed in this Thunderbird session; list its folder again first." };
    }

    try {
      return await readInlineBody(id, summary);
    } catch {
      return { id, error: "Thunderbird couldn't read this message; retry after sync." };
    }
  }));
}

async function readInlineBody(id, summary) {
    // This API returns inline text parts only; attachments are not retrieved.
    const parts = await messenger.messages.listInlineTextParts(id);
    const plain = parts.filter((part) => part.contentType === "text/plain");
    const html = parts.filter((part) => part.contentType === "text/html");
    let text = plain.map((part) => part.content).join("\n\n");
    if (!text && html.length) {
      const converted = await Promise.all(html.map((part) =>
        messenger.messengerUtilities.convertToPlainText(part.content)
      ));
      text = converted.join("\n\n");
    }
    const truncated = text.length > MAX_BODY_CHARS;
    if (truncated) text = text.slice(0, MAX_BODY_CHARS);
    return { ...summary, body_text: text, body_truncated: truncated };
}

async function stageTagProposals(args) {
  const items = Array.isArray(args.items) ? args.items : [];
  if (items.length < 1 || items.length > MAX_MESSAGES) {
    throw new Error(`items must contain between 1 and ${MAX_MESSAGES} proposals`);
  }
  const tags = await listTags();
  const tagByKey = new Map(tags.map((tag) => [tag.key, tag]));
  const seen = new Set(Array.from(pendingProposals.values(), (proposal) =>
    `${proposal.messageId}:${proposal.tagKey}`
  ));
  const batch = [];

  for (const item of items) {
    const summary = recentMessages.get(String(item.message_id));
    if (!summary) {
      throw new Error(`Message ${item.message_id} is stale; list the folder again`);
    }
    if (!summary.headerMessageId) {
      throw new Error(`Message ${item.message_id} has no stable Message-ID; refusing to stage a tag`);
    }
    if (safeText(item.folder_id) !== safeText(summary.folderId)) {
      throw new Error(`Folder mismatch for message ${item.message_id}`);
    }
    if (safeText(item.header_message_id) !== summary.headerMessageId) {
      throw new Error(`Message identity mismatch for message ${item.message_id}`);
    }
    const tag = tagByKey.get(safeText(item.tag_key));
    if (!tag) throw new Error(`Unknown Thunderbird tag key: ${item.tag_key}`);

    const pair = `${summary.id}:${tag.key}`;
    if (seen.has(pair)) continue;
    seen.add(pair);

    const id = crypto.randomUUID();
    const proposal = {
      id,
      messageId: summary.id,
      folderId: summary.folderId,
      headerMessageId: summary.headerMessageId,
      from: summary.from,
      subject: summary.subject,
      date: summary.date,
      currentTags: summary.tags,
      tagKey: tag.key,
      tagName: tag.name,
      rationale: safeText(item.rationale).slice(0, 500),
    };
    batch.push(proposal);
  }
  for (const proposal of batch) pendingProposals.set(proposal.id, proposal);
  const staged = batch.map(({ id, subject, tagName }) => ({ id, subject, tag: tagName }));
  return { staged_count: staged.length, proposals: staged, approval: "Open the Thunderbird Mail Review popup to review and apply selected tags." };
}

async function handleBridgeCommand(command) {
  switch (command.action) {
    case "list_folders":
      return await listFolders();
    case "list_tags":
      return await listTags();
    case "list_messages":
      return await listMessages(command.args || {});
    case "read_messages":
      return await readMessages(command.args || {});
    case "stage_tags":
      return await stageTagProposals(command.args || {});
    default:
      throw new Error(`Unsupported bridge action: ${command.action}`);
  }
}

async function pollOnce() {
  if (polling) return;
  polling = true;
  try {
    const response = await fetch(`${BRIDGE_URL}/v1/next`, {
      headers: await requestHeaders(),
      cache: "no-store",
    });
    if (response.status === 204) return;
    if (!response.ok) throw new Error(`Bridge returned HTTP ${response.status}`);
    const command = await response.json();
    let payload;
    try {
      payload = { request_id: command.request_id, result: await handleBridgeCommand(command) };
    } catch (error) {
      payload = { request_id: command.request_id, error: safeText(error?.message || error) };
    }
    await fetch(`${BRIDGE_URL}/v1/respond`, {
      method: "POST",
      headers: await requestHeaders(),
      body: JSON.stringify(payload),
      cache: "no-store",
    });
  } catch (_) {
    // OpenCode may not be running. The popup reports connection status.
  } finally {
    polling = false;
  }
}

async function bridgeStatus() {
  let headers;
  try {
    headers = await requestHeaders();
  } catch (_) {
    return { connected: false, tokenConfigured: false };
  }
  try {
    const response = await fetch(`${BRIDGE_URL}/v1/health`, { headers, cache: "no-store" });
    return { connected: response.ok, tokenConfigured: true };
  } catch (_) {
    return { connected: false, tokenConfigured: true };
  }
}

async function applyProposals(ids) {
  if (!Array.isArray(ids) || ids.length === 0) throw new Error("Select at least one proposal");
  const results = [];
  for (const proposalId of ids) {
    const proposal = pendingProposals.get(proposalId);
    if (!proposal) {
      results.push({ id: proposalId, ok: false, error: "Proposal no longer exists" });
      continue;
    }
    try {
      const current = await messenger.messages.get(proposal.messageId);
      if (safeText(current.headerMessageId) !== proposal.headerMessageId) {
        throw new Error("Message identity changed; refresh before applying");
      }
      if (!current.folder || safeText(current.folder.id) !== safeText(proposal.folderId)) {
        throw new Error("Message moved folders; refresh before applying");
      }
      const tags = new Set(Array.isArray(current.tags) ? current.tags : []);
      tags.add(proposal.tagKey);
      await messenger.messages.update(proposal.messageId, { tags: [...tags] });
      pendingProposals.delete(proposalId);
      results.push({ id: proposalId, ok: true, subject: proposal.subject, tag: proposal.tagName });
    } catch (error) {
      results.push({ id: proposalId, ok: false, subject: proposal.subject, error: safeText(error?.message || error) });
    }
  }
  return results;
}

messenger.runtime.onMessage.addListener(async (message) => {
  if (message?.type === "MAIL_BRIDGE_STATUS") {
    return { ...(await bridgeStatus()), pending: pendingProposals.size };
  }
  if (message?.type === "MAIL_BRIDGE_REVIEW") {
    return [...pendingProposals.values()];
  }
  if (message?.type === "MAIL_BRIDGE_APPLY") {
    return await applyProposals(message.ids);
  }
  return undefined;
});

setInterval(pollOnce, POLL_INTERVAL_MS);
pollOnce();
