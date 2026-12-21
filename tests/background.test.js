const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = readFileSync(path.join(__dirname, "../background.js"), "utf8");

function mockBridge({ parts = [], convertToPlainText, listInlineTextParts = async () => parts } = {}) {
  let popupListener;
  const context = vm.createContext({
    crypto: { randomUUID },
    setInterval() {},
    messenger: {
      storage: { local: { get: async () => ({}) } },
      runtime: { onMessage: { addListener(listener) { popupListener = listener; } } },
      messages: {
        list: async () => ({ messages: [1, 2].map(id => ({ id, headerMessageId: "synthetic" })) }),
        listInlineTextParts,
        tags: { list: async () => [ { key: "a", tag: "Alpha" }, { key: "b", tag: "Beta" } ] },
      },
      messengerUtilities: { convertToPlainText },
    },
  });
  vm.runInContext(source, context, { filename: "background.js" });
  const command = (action, args) => context.handleBridgeCommand({ action, args });
  return {
    list: () => command("list_messages", { folder_id: "folder" }),
    read: (ids = [1]) => command("read_messages", { message_ids: ids }),
    stage: (items) => command("stage_tags", { items }),
    review: () => popupListener({ type: "MAIL_BRIDGE_REVIEW" }),
  };
}

test("message summaries omit unsupported attachment metadata", async () => {
  const [summary] = await mockBridge().list();
  assert.equal(summary.id, 1);
  assert.equal(Object.hasOwn(summary, "hasAttachments"), false);
});

test("mixed reads preserve order, successes, and IDs for selective retry", async () => {
  const bridge = mockBridge({ async listInlineTextParts(id) {
    if (id === 2) throw new Error("synthetic stream timeout");
    return [];
  } });
  await bridge.list();
  const [failed, empty, stale] = await bridge.read([2, 1, 42]);
  assert.equal(failed.id, 2);
  assert.match(failed.error, /retry after sync/);
  assert.equal(empty.body_text, "");
  assert.equal(stale.id, 42);
  assert.match(stale.error, /list its folder/);
});

test("HTML conversion awaits all parts in MIME order before truncating", async () => {
  const bridge = mockBridge({
    parts: ["<p>first</p>", "<p>second</p>"].map((content) => ({ contentType: "text/html", content })),
    async convertToPlainText(content) {
      if (content === "<p>first</p>") {
        await new Promise((resolve) => setImmediate(resolve));
        return "first";
      }
      assert.equal(content, "<p>second</p>");
      return "x".repeat(12000);
    },
  });
  await bridge.list();
  const [message] = await bridge.read();
  assert.equal(message.body_text, "first\n\n" + "x".repeat(11993));
  assert.equal(message.body_truncated, true);
});

test("a plain text alternative is preferred over HTML conversion", async () => {
  const bridge = mockBridge({ parts: [
    { contentType: "text/html", content: "<b>alternative</b>" },
    { contentType: "text/plain", content: "plain" },
  ] });
  await bridge.list();
  const [message] = await bridge.read();
  assert.equal(message.body_text, "plain");
  assert.equal(message.body_truncated, false);
});

test("failed batches preserve existing proposals; retries skip existing and batch duplicates", async () => {
  const bridge = mockBridge();
  await bridge.list();
  const alpha = { message_id: 1, header_message_id: "synthetic", folder_id: "folder", tag_key: "a" };
  const beta = { ...alpha, tag_key: "b" };
  const original = await bridge.stage([alpha]);
  const before = await bridge.review();
  await assert.rejects(bridge.stage([beta, { ...alpha, header_message_id: "stale" }]), /identity mismatch/);
  assert.deepEqual(await bridge.review(), before);
  const result = await bridge.stage([alpha, beta, beta]);
  assert.equal(result.staged_count, 1);
  assert.equal(result.proposals[0].tag, "Beta");
  const pending = await bridge.review();
  assert.deepEqual(Array.from(pending, (proposal) => proposal.id), [original.proposals[0].id, result.proposals[0].id]);
  assert.equal((await bridge.stage([beta])).staged_count, 0);
});
