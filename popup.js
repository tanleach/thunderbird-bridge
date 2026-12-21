/* global messenger */

const statusNode = document.getElementById("status");
const summaryNode = document.getElementById("summary");
const proposalsNode = document.getElementById("proposals");
const resultNode = document.getElementById("result");
const refreshButton = document.getElementById("refresh");
const configureButton = document.getElementById("configure");
const applyButton = document.getElementById("apply");

let proposals = [];

function selectedIds() {
  return [...proposalsNode.querySelectorAll("input[type=checkbox]:checked")].map((node) => node.value);
}

function updateApplyButton() {
  applyButton.disabled = selectedIds().length === 0;
}

function renderProposals(items) {
  proposals = items;
  proposalsNode.replaceChildren();
  for (const proposal of items) {
    const card = document.createElement("article");
    card.className = "proposal";
    const header = document.createElement("header");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = proposal.id;
    checkbox.addEventListener("change", updateApplyButton);
    const title = document.createElement("span");
    title.className = "subject";
    title.textContent = proposal.subject || "(no subject)";
    header.append(checkbox, title);

    const meta = document.createElement("p");
    meta.className = "meta";
    meta.textContent = `${proposal.from || "Unknown sender"} · proposed tag: ${proposal.tagName || proposal.tagKey}`;
    const reason = document.createElement("p");
    reason.className = "reason";
    reason.textContent = proposal.rationale || "No rationale provided.";
    card.append(header, meta, reason);
    proposalsNode.append(card);
  }
  summaryNode.textContent = items.length
    ? `${items.length} proposal${items.length === 1 ? "" : "s"}; select only the tags you approve.`
    : "No pending proposals.";
  updateApplyButton();
}

async function refresh() {
  const state = await messenger.runtime.sendMessage({ type: "MAIL_BRIDGE_STATUS" });
  statusNode.textContent = state.connected
    ? `Local OpenCode bridge connected · ${state.pending} pending`
    : state.tokenConfigured
      ? "Bridge unavailable or token mismatch. Check that OpenCode is running and both tokens match."
      : "Bridge token not configured. Open Bridge settings and enter the token.";
  const items = await messenger.runtime.sendMessage({ type: "MAIL_BRIDGE_REVIEW" });
  renderProposals(items || []);
}

refreshButton.addEventListener("click", () => {
  resultNode.textContent = "";
  refresh().catch((error) => { resultNode.textContent = error.message; });
});

configureButton.addEventListener("click", () => {
  messenger.runtime.openOptionsPage();
});

applyButton.addEventListener("click", async () => {
  applyButton.disabled = true;
  resultNode.textContent = "Applying approved tags…";
  try {
    const results = await messenger.runtime.sendMessage({
      type: "MAIL_BRIDGE_APPLY",
      ids: selectedIds(),
    });
    const applied = results.filter((item) => item.ok).length;
    const failures = results.filter((item) => !item.ok);
    resultNode.textContent = `${applied} tag update${applied === 1 ? "" : "s"} applied.` +
      (failures.length ? `\nNot applied: ${failures.map((item) => `${item.subject || item.id}: ${item.error}`).join("; ")}` : "");
  } catch (error) {
    resultNode.textContent = error.message;
    updateApplyButton();
    return;
  }

  try {
    await refresh();
  } catch (error) {
    statusNode.textContent = `Could not refresh proposals: ${error.message}`;
  }
});

refresh().catch((error) => { statusNode.textContent = error.message; });
