"""Palboo's local delegation hint and Grok Bot stdio MCP."""
import http.client
import hashlib
import json
import os
from pathlib import Path
import re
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
    cli = os.environ.get("PALBOO_BIN") or (str(app) if app.is_file() else shutil.which("palboo"))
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


def delegation_spans(prompt, names):
    ordered_names = sorted((name for name in names if name), key=lambda name: (-len(name), name))
    known_names = "|".join(map(re.escape, ordered_names)) or r"(?!)"
    marker = re.compile(
        r"(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)|「(?P<legacy>[^「」]+)」"
        rf"|(?<![A-Za-z0-9_.%+/@-])@(?:(?P<name>{known_names})(?![\w@/-]|\.[^\W_])"
        r"|(?P<unknown>[^\W_][\w.-]*))"
    )
    adjacent_marker = re.compile(r"^(?:(?:和|与|及|、|&|and)\s*)?「[^「」]+」")
    fence_line = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")
    spans = []
    active = None
    fence = None
    for number, line in enumerate(re.split(r"\r\n?|\n", prompt), 1):
        block = fence_line.match(line)
        if fence:
            if active is not None:
                active[2] = number
            if block and block[1].startswith(fence) and not block[2].strip():
                fence = None
            continue
        if block and (block[1][0] == "~" or "`" not in block[2]):
            fence = block[1]
            if active is not None:
                active[2] = number
            continue
        content = line.lstrip(" \u200b")
        candidates = [] if line.startswith(("    ", "\t")) or content.startswith(">") else [
            match for match in marker.finditer(content)
            if match["name"] or match["unknown"]
            or (match["legacy"] and (match.start() == 0 or match["legacy"] in names))
        ]
        if candidates:
            first = candidates[0]
            before = content[:first.start()].replace("\u200b", "").strip()
            after = content[first.end():].replace("\u200b", "").strip()
            ambiguous = len(candidates) > 1 or (not before and adjacent_marker.match(after))
            span = [None if ambiguous else first["name"] or first["legacy"], number, number]
            spans.append(span)
            active = span if not before and not after else None
        elif not content.strip():
            active = None
        elif active is not None:
            active[2] = number
    return spans


def delegation_context(prompt):
    if not isinstance(prompt, str) or ("@" not in prompt and "「" not in prompt):
        return None
    catalog = mention_catalog()
    names = {row.get("name") for key in ("localAgents", "bots") for row in catalog.get(key, [])}
    spans = delegation_spans(prompt, names)
    if not spans:
        return None

    targets = list(mention_targets(catalog))
    routes = []
    for name, first, last in spans:
        location = f"第 {first} 行" if last == first else f"第 {first}–{last} 行"
        kinds = [kind for kind, label, _ in targets if label == name]
        if len(kinds) != 1:
            routes.append(f"{location}：目标不可用或有歧义，先确认，保留在原聊天。")
            continue
        # 只提供行号和已核对的名称，不把正文提升为开发者指令。
        label = json.dumps(name, ensure_ascii=False)
        kind = "本机 Agent（palboo agent）" if kinds[0] == "local" else "Grok Bot（palboo_grokbot.call_tool，先 grokbot__list 再 grokbot__ask）"
        routes.append(f"{location}：{label}，{kind}。")

    return ("Palboo 点名候选范围按用户原文的显式换行从 1 开始编号，空行计数：\n"
            + "\n".join(routes)
            + "\n先确认用户确实在委派，再按范围拆分任务。向每个对象只传范围内明确交给它的任务，去掉该处点名标记。"
            "范围外的任务由当前 Codex 聊天执行。范围外的正文、其他对象的任务和本机附件禁止转交。"
            "读取 palboo 技能的对应说明并核对回执。空任务先询问，不向前绑定。"
            "引用示例、讨论、明确指定本机执行或拒绝委派的内容按用户原意处理。"
            "查看进度、停止及追问已有调用时，沿用对应操作和会话。")


def prompt_submit():
    try:
        event = json.load(sys.stdin.buffer)
        if event.get("hook_event_name") != "UserPromptSubmit":
            return
        context = delegation_context(event.get("prompt"))
        if context:
            print(json.dumps({"hookSpecificOutput": {
                "hookEventName": "UserPromptSubmit", "additionalContext": context,
            }}, ensure_ascii=False))
    except (ValueError, TypeError, AttributeError):
        return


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
                  "serverInfo": {"name": "palboo-grokbot", "version": "0.4.5"},
                  "capabilities": {"tools": {}, "resources": {},
                                   "extensions": {"openai/mentions": {"searchTool": MENTIONS["name"]}}}}
    elif method == "tools/list":
        result = {"tools": [TOOL, MENTIONS]}
    elif method == "resources/list":
        result = {"resources": []}
    elif method == "resources/templates/list":
        result = {"resourceTemplates": []}
    elif method == "resources/read":
        result = read_mention(params.get("uri"))
        if result is None:
            return {"error": {"code": -32002, "message": "Palboo target is unavailable"}}
    elif method == "tools/call":
        args = params.get("arguments", {})
        if params.get("name") == MENTIONS["name"]:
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
    if sys.argv[1:] == ["--prompt-submit"]:
        prompt_submit()
        sys.exit(0)
    for line in sys.stdin.buffer:
        try:
            request = json.loads(line)
            if isinstance(request, dict) and "id" in request:
                print(json.dumps({"jsonrpc": "2.0", "id": request["id"], **reply(request)}), flush=True)
        except (ValueError, AttributeError, TypeError):
            print(json.dumps({"jsonrpc": "2.0", "id": None,
                              "error": {"code": -32600, "message": "Invalid request"}}), flush=True)
