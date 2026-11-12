/* global messenger */

const tokenInput = document.getElementById("token");
const statusNode = document.getElementById("status");

async function showStoredStatus() {
  const saved = await messenger.storage.local.get("bridgeToken");
  const token = typeof saved.bridgeToken === "string" ? saved.bridgeToken : "";
  statusNode.textContent = token.length >= 12
    ? "A token is stored. Enter a new token to replace it, or clear it."
    : "No token is stored.";
}

document.getElementById("save").addEventListener("click", async () => {
  const token = tokenInput.value.trim();
  if (token.length < 12) {
    statusNode.textContent = "Token must be at least 12 characters.";
    return;
  }
  await messenger.storage.local.set({ bridgeToken: token });
  tokenInput.value = "";
  statusNode.textContent = "Token saved. Refresh the popup to check the bridge connection.";
});

document.getElementById("clear").addEventListener("click", async () => {
  await messenger.storage.local.remove("bridgeToken");
  tokenInput.value = "";
  statusNode.textContent = "Token cleared.";
});

showStoredStatus().catch((error) => {
  statusNode.textContent = `Could not load settings: ${error.message}`;
});
