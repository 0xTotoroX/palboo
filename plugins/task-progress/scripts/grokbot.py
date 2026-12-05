"""Palboo's stdio MCP for the user's local Grok Bot provider."""
import http.client
import json
import sys

ACTIONS = ("grokbot__list", "grokbot__ask", "grokbot__check", "grokbot__interrupt")
TOOL = {
    "name": "call_tool",
    "description": "List existing Grok Bots or ask, check or interrupt a named Bot.",
    "inputSchema": {
        "type": "object",
        "properties": {
            "toolName": {"type": "string", "enum": list(ACTIONS)},
            "input": {"type": "object"},
        },
        "required": ["toolName", "input"],
        "additionalProperties": False,
    },
}


def provider(action, data):
    connection = http.client.HTTPConnection("127.0.0.1", 3417, timeout=55)
    try:
        connection.request("POST", "/v1/tools/" + action, json.dumps({"input": data}),
                           {"Content-Type": "application/json"})
        response = connection.getresponse()
        if response.status != 200:
            raise ValueError("Grok Bot provider returned HTTP %d" % response.status)
        body = response.read(2_000_001)
        if len(body) > 2_000_000:
            raise ValueError("Grok Bot response exceeds size limit")
        envelope = json.loads(body)
        if not isinstance(envelope, dict) or envelope.get("toolName") != action:
            raise ValueError("Unexpected Grok Bot provider response")
        return envelope
    finally:
        connection.close()


def execute(arguments):
    action, data = arguments.get("toolName"), arguments.get("input")
    if action not in ACTIONS or not isinstance(data, dict):
        raise ValueError("Expected a supported toolName and input object")
    fields = {
        "grokbot__list": set(), "grokbot__ask": {"agent", "message", "wait_seconds"},
        "grokbot__check": {"agent", "wait_seconds"}, "grokbot__interrupt": {"agent"},
    }
    if data.keys() - fields[action]:
        raise ValueError("Unexpected input fields")
    if action == "grokbot__ask" and not (isinstance(data.get("message"), str) and data["message"].strip()):
        raise ValueError("Expected a message")
    roster = provider(ACTIONS[0], {})
    if action == ACTIONS[0]:
        return roster
    catalog = (roster.get("result") or {}).get("catalog") or {}
    name = data.get("agent")
    matches = [bot for bot in catalog.get("bots", []) if bot.get("name") == name]
    if (roster.get("ok") is False or roster.get("isError") or catalog.get("version") != 1 or not catalog.get("account")
            or not catalog.get("revision") or catalog.get("stale") is not False
            or catalog.get("callUnavailable") or not isinstance(name, str) or not name.strip()
            or len(matches) != 1 or matches[0].get("available") is not True):
        raise ValueError("Verify the current account and an available, uniquely named Bot")
    return provider(action, data)


def reply(message):
    method, params = message.get("method"), message.get("params", {})
    result = {}
    if method == "initialize":
        versions = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")
        version = params.get("protocolVersion")
        result = {"protocolVersion": version if version in versions else versions[0],
                  "serverInfo": {"name": "palboo-grokbot", "version": "0.4.0"},
                  "capabilities": {"tools": {}}}
    elif method == "tools/list":
        result = {"tools": [TOOL]}
    elif method == "tools/call" and params.get("name") == "call_tool":
        try:
            envelope = execute(params.get("arguments", {}))
            result = {"content": [{"type": "text", "text": json.dumps(envelope, ensure_ascii=False)}],
                      "isError": bool(envelope.get("isError") or envelope.get("ok") is False)}
        except (OSError, http.client.HTTPException, ValueError, TypeError, AttributeError) as err:
            result = {"content": [{"type": "text", "text": "Grok Bot: " + str(err)}], "isError": True}
    elif method != "ping":
        return {"error": {"code": -32601, "message": "Method or tool not found"}}
    return {"result": result}


if __name__ == "__main__":
    for line in sys.stdin.buffer:
        try:
            request = json.loads(line)
            if isinstance(request, dict) and "id" in request:
                print(json.dumps({"jsonrpc": "2.0", "id": request["id"], **reply(request)}), flush=True)
        except (ValueError, AttributeError, TypeError):
            print(json.dumps({"jsonrpc": "2.0", "id": None,
                              "error": {"code": -32600, "message": "Invalid request"}}), flush=True)
