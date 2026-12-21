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

From the repository root, run **`./mail-review`**. On first use it creates a
private token and shows the add-on file to select in Thunderbird (**Add-ons
and Themes → ⚙ → Install Add-on From File…**). Paste the token under **Mail
review → Bridge settings** and save it. Open the project directory printed by
the helper in OpenCode, then try **“List my Thunderbird folders.”**

On subsequent runs, `./mail-review` just prints the project to open. You can
run the helper by its full path from any directory. If you already have a
token but haven't paired Thunderbird, or need to pair again, use
`./mail-review --pair` to display the existing token without replacing it.

The bridge uses one fixed loopback listener so the add-on can reach it. If
another OpenCode MCP process for this project is already listening, additional
processes proxy requests through that listener. A proxied body read requires
body access to be enabled in both the requesting process and the listener.

## Optional: body reads and tag review

The client is responsible for verifying the on-device model. The bridge does
not select a model or contact an inference endpoint. To opt into body reads,
set `THUNDERBIRD_MAIL_ALLOW_BODY` to `1` in the local project MCP config and
reload. List a folder, then request `mail_read_messages` for its listed IDs.
Mixed batches retain successes and report
failed IDs individually for retry after sync. Reinstall the updated XPI to
enable per-message results.

Review the proposed message/tag pairs in OpenCode before it stages them with
`mail_stage_tags`. No tags change until you select the approved suggestions
in Thunderbird's popup and click **Apply selected**.

## Development checks

Run the Python and JavaScript regression tests from the repository root:

```sh
python3 -m unittest discover -s tests -v
node --test tests/*.test.js
```

These checks use synthetic data and do not need a Thunderbird profile.

The manifest requires Thunderbird 148 or newer. MailExtension behavior can vary
by account and server type, so test folder access, message reads, and tag
synchronization on a small batch before relying on it.
