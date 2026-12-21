const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const popup = fs.readFileSync(path.join(__dirname, "..", "popup.js"), "utf8");

async function applyWithMockBridge(refreshFails) {
  const nodes = {};
  const document = {
    getElementById(id) {
      return nodes[id] = {
        addEventListener(event, callback) { this[event] = callback; },
      };
    },
  };
  let applied = false;
  let refreshAttempted = false;
  const runtime = {
    async sendMessage({ type, ids }) {
      switch (type) {
        case "MAIL_BRIDGE_STATUS":
          return { connected: true, pending: 0 };
        case "MAIL_BRIDGE_REVIEW":
          refreshAttempted = applied;
          if (applied && refreshFails) throw new Error("bridge unavailable");
          return [];
        case "MAIL_BRIDGE_APPLY":
          assert.deepEqual(Array.from(ids), ["a", "b"]);
          applied = true;
          return [{ ok: true }, { ok: false, id: "b", error: "missing tag" }];
        default:
          throw new Error(`Unexpected request: ${type}`);
      }
    },
  };
  const startup = vm.runInNewContext(popup, { document, messenger: { runtime } });
  nodes.proposals.replaceChildren = () => {};
  nodes.proposals.querySelectorAll = () => [];
  await startup;
  nodes.proposals.querySelectorAll = () => [{ value: "a" }, { value: "b" }];
  await nodes.apply.click();
  assert.equal(refreshAttempted, true);
  return nodes;
}

test("apply outcome survives the automatic refresh", async () => {
  const nodes = await applyWithMockBridge(false);
  assert.equal(nodes.result.textContent, "1 tag update applied.\nNot applied: b: missing tag");
});

test("a refresh error is visible alongside the partial apply outcome", async () => {
  const nodes = await applyWithMockBridge(true);
  assert.equal(nodes.result.textContent, "1 tag update applied.\nNot applied: b: missing tag");
  assert.equal(nodes.status.textContent, "Could not refresh proposals: bridge unavailable");
});
