import json
import os
import queue
import time
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Thread
from unittest.mock import Mock, patch

import mcp_server


class MCPServerTests(unittest.TestCase):
    def proxy_handler(self, payload):
        handler = Mock(path="/v1/mcp", headers={"Authorization": "Bearer test-only"})
        handler._read_json_body.return_value = payload
        with patch.object(mcp_server, "BRIDGE_TOKEN", "test-only"):
            mcp_server.BridgeHandler.do_POST(handler)
        return handler

    def test_listener_refuses_proxy_body_read_before_enqueue(self):
        with (
            patch.dict(os.environ, {"THUNDERBIRD_MAIL_ALLOW_BODY": "0"}),
            patch.object(mcp_server, "COMMANDS") as commands,
        ):
            handler = self.proxy_handler({"action": "read_messages", "args": {}, "deadline": 0})
        commands.put.assert_not_called()
        status, body = handler._json.call_args.args
        self.assertEqual(status, 403)
        self.assertIn("Message-body access is disabled", body["error"])

    def test_proxy_deadline_covers_listener_queue_time(self):
        with (
            patch.object(mcp_server, "PROXY_MODE", True),
            patch.object(mcp_server.time, "monotonic", return_value=100),
            patch.object(urllib.request, "urlopen") as transport,
        ):
            transport.return_value.__enter__.return_value.read.return_value = b'{"result": []}'
            mcp_server.bridge_call("list_tags", {}, timeout=3)
            payload = json.loads(transport.call_args.args[0].data)
        self.assertEqual(payload["deadline"], 103)
        # Even if the handler first receives the request after expiry, it cannot be dispatched.
        with (
            patch.object(mcp_server.time, "monotonic", return_value=104),
            patch.object(mcp_server, "COMMANDS", queue.Queue()),
            patch.object(mcp_server, "WAITERS", {}),
            patch.object(Event, "wait", return_value=False) as wait,
        ):
            handler = self.proxy_handler(payload)
            wait.assert_called_once_with(0.0)
            self.assertEqual(handler._json.call_args.args[0], 504)
            self.assertIsNone(mcp_server.next_command())

    def test_poll_skips_missing_and_expired_waiters_then_dispatches_live_command(self):
        now = time.monotonic()
        waiters = {key: (Event(), {}, deadline) for key, deadline in [("expired", now - 1), ("live", now + 60)]}
        commands = queue.Queue()
        for key in ["removed", "expired", "live"]:
            commands.put({"request_id": key})
        with patch.object(mcp_server, "COMMANDS", commands), patch.object(mcp_server, "WAITERS", waiters):
            self.assertEqual(mcp_server.next_command(), {"request_id": "live"})

    def test_poll_does_not_restart_wait_for_each_stale_command(self):
        with (
            patch.object(mcp_server, "COMMANDS") as commands,
            patch.object(mcp_server, "WAITERS", {}),
            patch.object(mcp_server.time, "monotonic", side_effect=[0, 0, 0.25, 0.5]),
        ):
            commands.get.return_value = {"request_id": "removed"}
            self.assertIsNone(mcp_server.next_command())
            self.assertEqual([call.kwargs["timeout"] for call in commands.get.call_args_list], [0.5, 0.25])

    def test_initialize_negotiates_requested_protocol(self):
        response = mcp_server.handle_mcp({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {"protocolVersion": "2025-03-26"},
        })
        self.assertEqual(response["result"]["protocolVersion"], "2025-03-26")
        self.assertIn("tools", response["result"]["capabilities"])

    def test_tools_list_does_not_include_mutating_tag_tool(self):
        response = mcp_server.handle_mcp({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
        names = {tool["name"] for tool in response["result"]["tools"]}
        self.assertIn("mail_stage_tags", names)
        self.assertNotIn("mail_apply_tags", names)

    def test_body_access_is_disabled_by_default(self):
        with patch.dict(os.environ, {}, clear=True):
            with patch.object(mcp_server, "bridge_request") as bridge_request:
                with self.assertRaises(PermissionError):
                    mcp_server.call_tool("mail_read_messages", {"message_ids": [17]})
                bridge_request.assert_not_called()

    def test_explicit_opt_in_forwards_mcp_read(self):
        with patch.dict(os.environ, {"THUNDERBIRD_MAIL_ALLOW_BODY": "1"}):
            with patch.object(mcp_server, "bridge_call") as forward:
                args = {"message_ids": [1]}
                self.assertIs(mcp_server.call_tool("mail_read_messages", args), forward.return_value)
                forward.assert_called_once_with("read_messages", args)

    def test_project_config_keeps_body_access_disabled_by_default(self):
        config_path = Path(__file__).resolve().parents[1] / ".opencode" / "opencode.json"
        config = json.loads(config_path.read_text(encoding="utf-8"))
        environment = config["mcp"]["servers"]["thunderbird-mail"]["environment"]
        self.assertEqual(environment["THUNDERBIRD_MAIL_ALLOW_BODY"], "0")

    def test_bridge_requires_exact_bearer_token(self):
        with patch.object(mcp_server, "BRIDGE_TOKEN", "a" * 12):
            self.assertTrue(mcp_server.authorization_header_valid(f"Bearer {'a' * 12}"))
            self.assertFalse(mcp_server.authorization_header_valid(None))
            self.assertFalse(mcp_server.authorization_header_valid("Bearer wrong"))
            self.assertFalse(mcp_server.authorization_header_valid(f"bearer {'a' * 12}"))

    def test_bridge_token_loads_from_configured_private_path(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "token"
            path.write_text("b" * 12 + "\n", encoding="utf-8")
            with patch.dict(os.environ, {"THUNDERBIRD_MAIL_BRIDGE_TOKEN_FILE": str(path)}):
                self.assertEqual(mcp_server.load_bridge_token(), "b" * 12)
                path.write_text("c" * 11 + "\n", encoding="utf-8")
                with self.assertRaisesRegex(RuntimeError, "at least 12 characters"):
                    mcp_server.load_bridge_token()

    def test_http_health_requires_bearer_token(self):
        with patch.object(mcp_server, "BRIDGE_TOKEN", "a" * 12):
            server = ThreadingHTTPServer(("127.0.0.1", 0), mcp_server.BridgeHandler)
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            url = f"http://127.0.0.1:{server.server_port}/v1/health"
            try:
                with self.assertRaises(urllib.error.HTTPError) as error:
                    urllib.request.urlopen(url, timeout=2)
                self.assertEqual(error.exception.code, 401)
                error.exception.close()

                request = urllib.request.Request(url, headers={"Authorization": f"Bearer {'a' * 12}"})
                with urllib.request.urlopen(request, timeout=2) as response:
                    self.assertEqual(response.status, 200)
                    self.assertEqual(json.load(response)["ok"], True)
            finally:
                server.shutdown()
                server.server_close()
                thread.join(timeout=2)

    def test_message_limit_is_bounded_before_request(self):
        with patch.object(mcp_server, "bridge_request") as bridge_request:
            with self.assertRaises(ValueError):
                mcp_server.call_tool("mail_list_messages", {"folder_id": "folder", "limit": 21})
            bridge_request.assert_not_called()


if __name__ == "__main__":
    unittest.main()
