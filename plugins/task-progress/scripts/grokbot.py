"""Palboo delegation target discovery and Grok Bot stdio MCP."""
import http.client
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from urllib.parse import quote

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
MENTIONS = {
    "name": "search_targets",
    "title": "Palboo",
    "description": "Find an available Grok Bot or local Agent by name.",
    "inputSchema": {
        "type": "object",
        "properties": {"query": {"type": "string"}},
        "required": ["query"],
        "additionalProperties": False,
    },
    "annotations": {"readOnlyHint": True},
    "_meta": {"ui": {"visibility": ["app"]}},
}


def mention_catalog():
    app = Path("/Applications/Palboo.app/Contents/MacOS/palboo")
    cli = (os.environ.get("PALBOO_BIN") or "").strip() or (str(app) if app.is_file() else shutil.which("palboo"))
    if not cli:
        return {}
    try:
        result = subprocess.run([cli, "config", "catalog", "bots"], capture_output=True,
                                check=True, timeout=4)
        return json.loads(result.stdout)
    except (OSError, subprocess.SubprocessError, ValueError):
        return {}


def mention_targets(catalog):
    if catalog.get("localEnabled") is True:
        for row in catalog.get("localAgents", []):
            if row.get("id") and row.get("name") and row.get("available") is True:
                yield "local", row["name"], "palboo://agent/" + quote(row["id"], safe="")
    if (catalog.get("botEnabled") is not True or catalog.get("stale") is not False
            or catalog.get("callUnavailable") or not catalog.get("account")):
        return
    bots = catalog.get("bots", [])
    for row in bots:
        name, bot_id = row.get("name"), row.get("id")
        if not name or not bot_id or row.get("available") is not True or row.get("hidden"):
            continue
        if sum(bot.get("name") == name for bot in bots) != 1:
            continue
        identity = json.dumps([catalog["account"], bot_id], ensure_ascii=False).encode()
        yield "bot", name, "palboo://bot/" + hashlib.sha256(identity).hexdigest()


def search_mentions(query):
    term = query.strip().casefold()
    found = [row for row in mention_targets(mention_catalog()) if term in row[1].casefold()]
    found.sort(key=lambda row: (row[1].casefold() != term, not row[1].casefold().startswith(term)))
    items = [{"type": "resource_link", "uri": uri, "name": name, "mimeType": "text/plain",
              "description": "Local Agent" if kind == "local" else "Grok Bot"}
             for kind, name, uri in found[:24]]
    return {"content": [], "structuredContent": {"items": items}}


def read_mention(uri):
    for kind, name, target_uri in mention_targets(mention_catalog()):
        if target_uri == uri:
            category = "local Agent" if kind == "local" else "Grok Bot"
            detail = f"Palboo {category}: {name}. If the user delegates a task, follow the Palboo skill."
            return {"contents": [{"uri": uri, "mimeType": "text/plain", "text": detail}]}
    return None


def provider(action, data):
    wait = data.get("wait_seconds") if isinstance(data, dict) else None
    timeout = 55
    if isinstance(wait, (int, float)) and not isinstance(wait, bool) and wait > 0:
        timeout = max(55, min(int(wait) + 15, 315))
    connection = http.client.HTTPConnection("127.0.0.1", 3417, timeout=timeout)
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


def require_delegation_enabled():
    codex_env = (os.environ.get("CODEX_HOME") or "").strip()
    codex = Path(codex_env).expanduser() if codex_env else Path.home() / ".codex"
    try:
        enabled = json.loads((codex / "palboo" / "delegation-master.json").read_bytes())
    except FileNotFoundError:
        return
    if enabled is not True:
        raise ValueError("Agent delegation is paused in Palboo Settings")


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
    if action == "grokbot__ask":
        if not (isinstance(data.get("message"), str) and data["message"].strip()):
            raise ValueError("Expected a message")
        require_delegation_enabled()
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
    if action == "grokbot__ask":
        require_delegation_enabled()
    return provider(action, data)


def mentions_enabled(argv=None):
    args = sys.argv[1:] if argv is None else argv
    if "--no-mentions" in args:
        return False
    flag = (os.environ.get("PALBOO_GROKBOT_NO_MENTIONS") or "").strip().lower()
    return flag not in {"1", "true", "yes"}


def reply(message, mentions=True):
    method = message.get("method")
    raw_params = message.get("params")
    if raw_params is None:
        params = {}
    elif isinstance(raw_params, dict):
        params = raw_params
    else:
        return {"error": {"code": -32602, "message": "Expected params object"}}
    result = {}
    if method == "initialize":
        versions = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")
        version = params.get("protocolVersion")
        capabilities = {"tools": {}}
        if mentions:
            capabilities["resources"] = {}
            capabilities["extensions"] = {"openai/mentions": {"searchTool": MENTIONS["name"]}}
        result = {"protocolVersion": version if version in versions else versions[0],
                  "serverInfo": {"name": "palboo-grokbot", "version": "0.5.1"},
                  "capabilities": capabilities}
    elif method == "tools/list":
        result = {"tools": [TOOL, MENTIONS] if mentions else [TOOL]}
    elif mentions and method == "resources/list":
        result = {"resources": []}
    elif mentions and method == "resources/templates/list":
        result = {"resourceTemplates": []}
    elif mentions and method == "resources/read":
        result = read_mention(params.get("uri"))
        if result is None:
            return {"error": {"code": -32002, "message": "Palboo target is unavailable"}}
    elif method == "tools/call":
        raw_args = params.get("arguments")
        args = {} if raw_args is None else raw_args
        if not isinstance(args, dict):
            return {"error": {"code": -32602, "message": "Expected tool arguments object"}}
        if mentions and params.get("name") == MENTIONS["name"]:
            query = args.get("query")
            if not isinstance(query, str):
                return {"error": {"code": -32602, "message": "Expected a search query"}}
            result = search_mentions(query)
        elif params.get("name") == "call_tool":
            try:
                envelope = execute(args)
                result = {"content": [{"type": "text", "text": json.dumps(envelope, ensure_ascii=False)}],
                          "isError": bool(envelope.get("isError") or envelope.get("ok") is False)}
            except (OSError, http.client.HTTPException, ValueError, TypeError, AttributeError) as err:
                result = {"content": [{"type": "text", "text": "Grok Bot: " + str(err)}], "isError": True}
        else:
            return {"error": {"code": -32601, "message": "Unsupported tool"}}
    elif method != "ping":
        return {"error": {"code": -32601, "message": "Method or tool not found"}}
    return {"result": result}


if __name__ == "__main__":
    with_mentions = mentions_enabled()
    for line in sys.stdin.buffer:
        if not line.strip():
            continue
        try:
            request = json.loads(line)
            if isinstance(request, dict) and "id" in request:
                print(json.dumps({"jsonrpc": "2.0", "id": request["id"],
                                  **reply(request, mentions=with_mentions)}), flush=True)
        except (ValueError, AttributeError, TypeError):
            print(json.dumps({"jsonrpc": "2.0", "id": None,
                              "error": {"code": -32600, "message": "Invalid request"}}), flush=True)
