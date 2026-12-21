import json
import os
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from unittest.mock import patch

import mcp_server


class MCPServerTests(unittest.TestCase):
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
