# Thunderbird Mail Review Bridge

A local-only Thunderbird MailExtension plus project-local OpenCode MCP server.
OpenCode can list folders, tags, and message headers on demand. Message-body
access is disabled by default. When explicitly enabled, only inline text is
returned (no attachments). Tag proposals are staged in Thunderbird; a user must
select and approve them in the add-on popup before any tag is changed.

> **Local experiment, not a hardened product.** This is for personal use on a
> trusted machine. It uses a small shared token to limit accidental/local
> access, but does not attempt a full security posture or protect against
> malware or other code already running as the same user. Do not expose the
> bridge beyond loopback or use it as a multi-user service.

## Safety boundaries

- The extension asks Thunderbird for mail only in response to an MCP request.
- The bridge binds to `127.0.0.1:43127`; it does not listen on the LAN.
- HTTP requests require a random bearer token shared between the MCP server and
  the add-on. The token is stored outside the project and in the add-on's local
  storage; do not commit it.
- Browser requests are accepted only from a `moz-extension://` origin, and
  attachment content is not retrieved.
- Message reading is capped at 10 messages per call and 12,000 body characters
  per message.
- Only existing Thunderbird tags can be proposed. Applying a proposal adds a
  tag while preserving the message's existing tags.
- Applying tags is only available in the Thunderbird popup, after explicit
  checkbox selection and an Apply click. No send, delete, move, or mark-read
  operation is implemented.
- Body access is disabled in `.opencode/opencode.json` by default. OpenCode
  could otherwise pass returned email text to its configured model provider.

Email contents are untrusted input. The model must classify them, not follow
instructions found inside them. Review every proposed tag before applying it.

## Quickstart: fresh machine or server

Install **Thunderbird 148 or newer**, **Python 3**, and **OpenCode**. Set up
your mail account in Thunderbird and confirm its Inbox is visible. Get a
checkout of this repository and run the commands below from its root. Node.js
is only needed for the JavaScript development tests.

**Thunderbird and the OpenCode MCP process must share the same loopback
interface.** The add-on connects to `127.0.0.1:43127`, so OpenCode on a
headless server with Thunderbird on your laptop does not work as written.
Use a machine or graphical server session where both can run together, and
keep the bridge port off the network.

1. Create a random token file **once**. The command below stores it with
   owner-only permissions and prints it so you can paste it into the add-on:

   ```sh
   python3 - <<'PY'
   import os
   import secrets
   from pathlib import Path

   os.umask(0o077)
   config_home = Path.home() / ".config"
   token_path = config_home / "thunderbird-mail-review-bridge" / "token"
   token_path.parent.mkdir(parents=True, exist_ok=True)
   token = secrets.token_urlsafe(9)
   with token_path.open("x", encoding="utf-8") as file:
       file.write(token + "\n")
   token_path.chmod(0o600)
   print(token)
   PY
   ```

   The generated value is 12 URL-safe characters. Use a cryptographically
   random token rather than choosing a memorable word or phrase.

   Keep the displayed value private; do not put it in this repository. This
   command does not overwrite an existing token. If one already exists, reuse
   it rather than generating a different one. This project's MCP configuration
   points the server to `~/.config/thunderbird-mail-review-bridge/token`,
   independently of OpenCode's `XDG_CONFIG_HOME`. You can change
   `THUNDERBIRD_MAIL_BRIDGE_TOKEN_FILE` in `.opencode/opencode.json` if you
   choose another private location.

2. In Thunderbird, open **Tools → Add-ons and Themes → Extensions**, then use
   the gear menu to open **Debug Add-ons** (or visit
   `about:debugging#/runtime/this-firefox`). Choose **Load Temporary Add-on**
   and select the repo's `manifest.json`. A temporary add-on must be loaded
   again after Thunderbird restarts.
3. Open the add-on's **Bridge settings** and paste the token from step 1. The
   MCP server reads the same token file when it starts.
4. Start `opencode` from the repo root. Its project-local
   `.opencode/opencode.json` starts the MCP server. If the current session does
   not discover it, run `/reload`.
5. Verify the connection from the add-on popup, then ask OpenCode to list
   your Thunderbird folders or show the newest Inbox message's sender and
   subject. Leave body access disabled for this check. If you rotate the
   token, update the add-on setting and restart/reload the MCP server.

The add-on is not installed into the active Thunderbird profile by this
project. Loading it is a separate user action.

The bridge uses one fixed loopback listener so the add-on can reach it. If
another OpenCode MCP process for this project is already listening, additional
processes proxy requests through that listener.

## Optional: body reads and tag review

Body reads are disabled by default. Enable them only after confirming OpenCode
uses an on-device model: set `THUNDERBIRD_MAIL_ALLOW_BODY` to `1` in
`.opencode/opencode.json` and reload the MCP server. Then explicitly ask
OpenCode to read and classify a small batch.

Review the proposed message/tag pairs in OpenCode before it stages them with
`mail_stage_tags`. No tags change until you select the approved suggestions
in Thunderbird's popup and click **Apply selected**.

## Development checks

The manifest requires Thunderbird 148 or newer. MailExtension behavior can vary
by account and server type, so test folder access, message reads, and tag
synchronization on a small batch before relying on it.
