#!/usr/bin/env python3
"""Browse local delegation history on demand. All output is JSON on stdout."""

import argparse
from collections import Counter
from contextlib import closing
import json
import os
from pathlib import Path
import re
import sqlite3
import sys


class HistoryError(Exception):
    """A public reason code, safe to print without exposing file contents."""


def file_id(value):
    return isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9._-]{0,159}", value)


def opaque_id(value):
    # An external delegation parent can be a logical name with a colon.
    return isinstance(value, str) and 0 < len(value) <= 256 and value.isprintable()


def regular(root, path):
    return path.is_file() and path.resolve() == path and path.is_relative_to(root)


def object_json(data):
    value = json.loads(data)
    if not isinstance(value, dict):
        raise HistoryError("invalid_record")
    return value


def json_records(path):
    with path.open("rb") as stream:
        for line in stream:
            if line.strip():
                yield object_json(line)


def record_files(root, directory):
    path = root / directory
    if path.resolve() != path:
        raise HistoryError("symlink_directory")
    try:
        return sorted(p for p in path.iterdir() if p.suffix == ".json")
    except FileNotFoundError:
        return []


def v1(data):
    return type(data.get("formatVersion")) is int and data["formatVersion"] == 1


class Catalog:
    """Only small mapping records and cache filenames are needed to list chats."""

    def __init__(self, host):
        self.rows = {}
        self.edges = []
        self.issues = Counter()
        self.blocked_ids = set()
        self.host = host
        self.index_present = (host / "mapping-store/threads").is_dir()
        for kind in ("threads", "delegations"):
            for path in record_files(host, "mapping-store/" + kind):
                try:
                    if not regular(host, path):
                        raise HistoryError("unsafe_mapping")
                    data = object_json(path.read_bytes())
                    if not v1(data):
                        raise HistoryError("unknown_mapping_version")
                    if kind == "threads":
                        self.add_thread(path.stem, data)
                    else:
                        self.add_edge(path.stem, data)
                except (ValueError, OSError, HistoryError) as error:
                    self.issues[str(error) if isinstance(error, HistoryError) else "unreadable_mapping"] += 1
                    if kind == "threads":
                        self.blocked_ids.add(path.stem)

        for path in record_files(host, "antigravity-history"):
            if not file_id(path.stem) or not regular(host, path):
                self.issues["invalid_cache_file"] += 1
            elif path.stem not in self.blocked_ids and path.stem not in self.rows:
                self.rows[path.stem] = dict(id=path.stem, provider="antigravity", origin="cache_filename")

        for edge in self.edges:
            for field, provider in (("parent", "sourceProvider"), ("child", "targetProvider")):
                key = edge[field]
                if key not in self.rows:
                    self.rows[key] = dict(id=key, provider=edge[provider], origin="relation")
                elif self.rows[key]["provider"] != edge[provider]:
                    self.issues["provider_conflict"] += 1
                    self.blocked_ids.add(key)

    def add_thread(self, key, data):
        if not file_id(key) or data.get("hostThreadId") != key:
            raise HistoryError("thread_id_mismatch")
        provider = data.get("harnessId")
        if not file_id(provider):
            raise HistoryError("invalid_provider")
        archived = data.get("archived")
        row = dict(id=key, origin="mapping", provider=provider, archived=archived if isinstance(archived, bool) else None)
        ref = data.get("nativeSessionRef")
        if isinstance(ref, dict) and v1(ref) and ref.get("harnessId") == provider and file_id(ref.get("nativeSessionId")):
            row["nativeId"] = ref["nativeSessionId"]
        else:
            row["refIssue"] = "unverified_native_reference"
        fork = data.get("forkSource")
        if isinstance(fork, dict) and opaque_id(fork.get("hostThreadId")):
            row["forkedFrom"] = fork["hostThreadId"]
        self.rows[key] = row

    def add_edge(self, key, data):
        parent, child = data.get("parentHostThreadId"), data.get("childHostThreadId")
        source, target = data.get("sourceHarnessId"), data.get("targetHarnessId")
        if (key != data.get("delegationId") or not opaque_id(parent) or not opaque_id(child)
                or not file_id(source) or not file_id(target)):
            raise HistoryError("invalid_delegation")
        self.edges.append(dict(id=key, parent=parent, child=child, sourceProvider=source, targetProvider=target))

    def lookup(self, key):
        if key in self.blocked_ids:
            raise HistoryError("conflicting_or_invalid_mapping")
        if key in self.rows:
            return self.rows[key]
        matches = [r for r in self.rows.values() if r.get("nativeId") == key]
        if len(matches) != 1:
            raise HistoryError("ambiguous_native_id" if matches else "id_not_indexed")
        if matches[0]["id"] in self.blocked_ids:
            raise HistoryError("conflicting_or_invalid_mapping")
        return matches[0]

    def summary(self):
        return dict(indexPresent=self.index_present, threads=len(self.rows), origins=Counter(
            r["origin"] for r in self.rows.values()), mappedProviders=Counter(
            r["provider"] for r in self.rows.values() if r["origin"] == "mapping"),
            delegations=len(self.edges), issues=self.issues)


def message(messages, role, text):
    if isinstance(text, str) and text.strip():
        messages.append(dict(role=role, text=text))


def array(value):
    if not isinstance(value, list) or not all(isinstance(item, dict) for item in value):
        raise HistoryError("invalid_body_format")
    return value


def cache_messages(path, expected):
    data = object_json(path.read_bytes())
    if not v1(data) or not file_id(data.get("nativeSessionId")):
        raise HistoryError("unknown_cache_format")
    if expected and expected != data["nativeSessionId"]:
        raise HistoryError("cache_identity_mismatch")
    messages = []
    for turn in array(data.get("turns")):
        for part in array(turn.get("input")):
            if part.get("type") == "text":
                message(messages, "user", part.get("text"))
        for wrapper in array(turn.get("items")):
            item = wrapper.get("item")
            if isinstance(item, dict) and item.get("type") == "agentMessage":
                message(messages, "assistant", item.get("text"))
    return messages, data["nativeSessionId"]


def antigravity_messages(root, native):
    logs = root / "brain" / native / ".system_generated/logs"
    for filename in ("transcript_full.jsonl", "transcript.jsonl"):
        path = logs / filename
        if regular(root, path):
            messages = []
            roles = {("USER_INPUT", "USER_EXPLICIT"): "user", ("PLANNER_RESPONSE", "MODEL"): "assistant"}
            for step in json_records(path):
                role = roles.get((str(step.get("type")), str(step.get("source"))))
                if role:
                    message(messages, role, step.get("content"))
            return filename, messages
    if any(regular(root, root / "conversations" / (native + suffix)) for suffix in (".db", ".pb")):
        raise HistoryError("native_database_without_transcript")
    raise HistoryError("native_transcript_missing")


def grok_messages(root, native):
    files = [p for p in root.glob("sessions/*/" + native + "/updates.jsonl") if regular(root, p)]
    if len(files) != 1:
        raise HistoryError("ambiguous_native_files" if files else "native_transcript_missing")
    messages = []
    roles = {"user_message_chunk": "user", "agent_message_chunk": "assistant"}
    for item in json_records(files[0]):
        if item.get("method") != "session/update":
            continue
        params = item.get("params")
        if not isinstance(params, dict) or params.get("sessionId") != native:
            raise HistoryError("grok_identity_mismatch")
        update = params.get("update")
        if not isinstance(update, dict):
            raise HistoryError("invalid_body_format")
        role = roles.get(str(update.get("sessionUpdate")))
        content = update.get("content")
        if role and isinstance(content, dict) and content.get("type") == "text":
            text = content.get("text")
            if isinstance(text, str) and text:
                messages.append(dict(role=role, text=text))
    return "grok_updates", messages


def zcode_messages(root, native):
    path = root / "cli/db/db.sqlite"
    if not regular(root, path):
        raise HistoryError("zcode_database_missing")

    def snapshot_identity():
        # immutable=1 avoids creating a shared-memory file beside a retired database.
        # It also ignores journals, so never use it on an uncheckpointed snapshot.
        for suffix in ("-wal", "-journal"):
            sidecar = path.with_name(path.name + suffix)
            if sidecar.is_symlink() or (sidecar.exists() and sidecar.stat().st_size):
                raise HistoryError("zcode_snapshot_not_settled")
        st = path.stat()
        return st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns

    snapshot = snapshot_identity()
    messages = []
    kinds = {"user": ("user_prompt", "real_user"), "assistant": ("assistant_response", "agent_runtime")}
    try:
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
            if db.execute("SELECT id FROM session WHERE id=?", (native,)).fetchall() != [(native,)]:
                raise HistoryError("zcode_session_missing")
            for meta, body in db.execute("""
                    SELECT m.data, p.data FROM message m JOIN part p
                    ON p.session_id=m.session_id AND p.message_id=m.id
                    WHERE m.session_id=? ORDER BY m.sequence, m.id, p.sequence, p.id""", (native,)):
                msg = object_json(meta)
                role, semantics = msg.get("role"), msg.get("semantics")
                if not isinstance(semantics, dict) or not isinstance(role, str) or msg.get("synthetic"):
                    continue
                if kinds.get(role) != (semantics.get("kind"), semantics.get("origin")):
                    continue
                if semantics.get("uiVisibility") != "visible" or semantics.get("transcriptVisibility") != "visible":
                    continue
                part = object_json(body)
                if part.get("type") == "text" and not part.get("synthetic") and not part.get("ignored"):
                    message(messages, role, part.get("text"))
    except (sqlite3.Error, TypeError) as error:
        raise HistoryError("unreadable_zcode_database") from error
    if snapshot != snapshot_identity():
        raise HistoryError("zcode_snapshot_not_settled")
    return "zcode_sqlite", messages


def codex_messages(root, native):
    matches = []
    for folder in ("sessions/*/*/*", "archived_sessions"):
        for path in root.glob(folder + "/rollout-*-" + native + "*.jsonl"):
            if not regular(root, path):
                continue
            with path.open("rb") as stream:
                header = object_json(stream.readline())
            payload = header.get("payload")
            if header.get("type") == "session_meta" and isinstance(payload, dict) and payload.get("id") == native:
                matches.append(path)
    if len(matches) != 1:
        raise HistoryError("ambiguous_native_files" if matches else "no_matching_codex_rollout")
    messages = []
    for item in json_records(matches[0]):
        payload = item.get("payload")
        if not isinstance(payload, dict):
            continue
        if item.get("type") == "session_meta" and payload.get("id") != native:
            raise HistoryError("codex_identity_mismatch")
        if item.get("type") != "event_msg" or payload.get("thread_id", native) != native:
            continue
        kind = payload.get("type")
        if kind in ("user_message", "agent_message"):
            message(messages, "user" if kind == "user_message" else "assistant", payload.get("message"))
        elif kind == "item_completed":
            completed = payload.get("item")
            if not isinstance(completed, dict) or completed.get("type") not in ("UserMessage", "AgentMessage"):
                continue
            role = "user" if completed["type"] == "UserMessage" else "assistant"
            for part in array(completed.get("content")):
                if part.get("type") in ("text", "Text"):
                    message(messages, role, part.get("text"))
    return "codex_rollout", messages


def merge_messages(messages):
    merged = []
    for item in messages:
        if merged and merged[-1]["role"] == item["role"]:
            merged[-1]["text"] += item["text"]
        else:
            merged.append(dict(item))
    return merged


def grok_sessions(root, *, query=None, cwd=None, limit=10):
    sessions_dir = root / "sessions"
    if not sessions_dir.is_dir() or sessions_dir.resolve() != sessions_dir:
        return []
    want_cwd = str(Path(cwd).expanduser().resolve()) if cwd else None
    needle = query.casefold() if query else None
    rows = []
    for path in sessions_dir.glob("*/*/summary.json"):
        if not regular(root, path):
            continue
        try:
            data = object_json(path.read_bytes())
        except (ValueError, OSError, HistoryError):
            continue
        info = data.get("info") if isinstance(data.get("info"), dict) else {}
        sid = info.get("id") or path.parent.name
        if not file_id(sid):
            continue
        session_cwd = info.get("cwd") if isinstance(info.get("cwd"), str) else ""
        title = data.get("session_summary") if isinstance(data.get("session_summary"), str) else ""
        updated = (data.get("last_active_at") if isinstance(data.get("last_active_at"), str)
                   else data.get("updated_at") if isinstance(data.get("updated_at"), str)
                   else data.get("created_at") if isinstance(data.get("created_at"), str) else "")
        created = data.get("created_at") if isinstance(data.get("created_at"), str) else ""
        model = data.get("current_model_id") if isinstance(data.get("current_model_id"), str) else None
        count = data.get("num_chat_messages") if isinstance(data.get("num_chat_messages"), int) else data.get("num_messages")
        if want_cwd:
            try:
                norm_cwd = str(Path(session_cwd).resolve()) if session_cwd.startswith("/") else session_cwd
            except OSError:
                norm_cwd = session_cwd
            norm_cwd = norm_cwd.rstrip("/") or "/"
            norm_want = want_cwd.rstrip("/") or "/"
            if norm_want != "/" and norm_cwd != norm_want and not norm_cwd.startswith(norm_want + "/"):
                continue
        if needle and not any(needle in field.casefold() for field in (sid, title, session_cwd)):
            continue
        row = dict(id=sid, cwd=session_cwd, title=title, updatedAt=updated)
        if created:
            row["createdAt"] = created
        if model:
            row["model"] = model
        if isinstance(count, int):
            row["messageCount"] = count
        rows.append(row)
    rows.sort(key=lambda r: (r["updatedAt"], r["id"]), reverse=True)
    return rows[:limit]


def codex_sessions(root, *, query=None, limit=10):
    index = root / "session_index.jsonl"
    if not regular(root, index):
        return []
    needle = query.casefold() if query else None
    latest = {}
    with index.open("rb") as stream:
        for line in stream:
            if not line.strip():
                continue
            try:
                data = object_json(line)
            except (ValueError, HistoryError):
                continue
            sid = data.get("id")
            if not file_id(sid):
                continue
            title = data.get("thread_name") if isinstance(data.get("thread_name"), str) else ""
            updated = data.get("updated_at") if isinstance(data.get("updated_at"), str) else ""
            prev = latest.get(sid)
            if prev is None or updated >= prev["updatedAt"]:
                latest[sid] = dict(id=sid, title=title, updatedAt=updated)
    rows = [
        row for row in latest.values()
        if not needle or needle in row["id"].casefold() or needle in row["title"].casefold()
    ]
    rows.sort(key=lambda r: (r["updatedAt"], r["id"]), reverse=True)
    return rows[:limit]


def antigravity_sessions(root, *, query=None, cwd=None, limit=10):
    db_path = root / "conversation_summaries.db"
    if not regular(root, db_path):
        return []
    clauses, params = [], []
    if query:
        clauses.append(
            "(instr(lower(conversation_id), lower(?)) OR instr(lower(title), lower(?)) "
            "OR instr(lower(preview), lower(?)) OR instr(lower(workspace_uris), lower(?)))"
        )
        params.extend([query] * 4)
    if cwd:
        resolved = str(Path(cwd).expanduser().resolve())
        clauses.append("instr(lower(workspace_uris), lower(?))")
        params.append(resolved)
    where = (" WHERE " + " AND ".join(clauses)) if clauses else ""
    try:
        with closing(sqlite3.connect(db_path.as_uri() + "?mode=ro", uri=True)) as db:
            rows = db.execute(
                f"SELECT conversation_id, title, last_modified_time, workspace_uris "
                f"FROM conversation_summaries{where} ORDER BY last_modified_time DESC LIMIT ?",
                (*params, limit),
            ).fetchall()
    except sqlite3.Error as error:
        raise HistoryError("unreadable_antigravity_index") from error
    result = []
    for cid, title, updated, workspaces in rows:
        if not file_id(cid):
            continue
        item = dict(id=cid, title=title or "", updatedAt=updated or "")
        if isinstance(workspaces, str) and workspaces:
            item["workspaces"] = workspaces
        result.append(item)
    return result


def read_body(catalog, row, roots, *, merge=False):
    key, provider = row["id"], row["provider"]
    native = row.get("nativeId")
    if row.get("refIssue"):
        raise HistoryError(row["refIssue"])
    source = None
    if provider == "antigravity" and row["origin"] != "native" and file_id(key):
        path = catalog.host / "antigravity-history" / (key + ".json")
        if regular(catalog.host, path):
            messages, native = cache_messages(path, native)
            if messages:
                source = "host_antigravity_cache"
    if source is None:
        if provider not in roots:
            raise HistoryError("unsupported_provider")
        if native is None and row["origin"] == "relation" and provider == "codex":
            native = key
        if not file_id(native):
            raise HistoryError("native_id_unknown")
        readers = {"antigravity": antigravity_messages, "grok": grok_messages, "codex": codex_messages,
                   "zcode": zcode_messages}
        source, messages = readers[provider](roots[provider], native)
    if merge:
        messages = merge_messages(messages)
    roles = Counter(m["role"] for m in messages)
    availability = "available" if len(roles) == 2 else "partial" if roles else "unavailable"
    result = dict(id=key, nativeId=native, provider=provider, source=source, availability=availability,
                  roles=roles, messages=messages)
    if not roles:
        result["reason"] = "no_supported_message_text"
    if source == "transcript.jsonl":
        result["possiblyTruncated"] = True
    return result


def read_result(catalog, row, roots, *, merge=False):
    try:
        return read_body(catalog, row, roots, merge=merge)
    except (HistoryError, OSError, ValueError, RecursionError) as error:
        reason = str(error) if isinstance(error, HistoryError) else "unreadable_or_invalid_data"
        return dict(id=row["id"], provider=row["provider"], source=None, availability="unavailable", reason=reason)


def default_root(env, fallback):
    return Path(os.environ.get(env) or Path.home() / fallback)


def cli():
    parser = argparse.ArgumentParser(prog="palboo agent history", description=__doc__)
    parser.add_argument("--host-dir", type=Path, default=default_root("CODEXHOST_DATA_DIR", ".codexhost"))
    parser.add_argument("--codex-home", type=Path, default=default_root("CODEX_HOME", ".codex"))
    parser.add_argument("--grok-home", type=Path, default=default_root("GROK_HOME", ".grok"))
    parser.add_argument("--agy-home", type=Path, default=Path.home() / ".gemini/antigravity-cli")
    parser.add_argument("--zcode-home", type=Path, default=Path(os.environ.get("ZCODE_DATA_BASE_DIR") or Path.home()) / ".zcode",
                        help="ZCode data directory containing a settled cli/db/db.sqlite snapshot")
    sub = parser.add_subparsers(dest="command")
    sub.add_parser("summary", help="print aggregate counts only (default)")
    sub.add_parser("list", help="print thread identifiers and metadata")
    edges = sub.add_parser("relations", help="print recorded delegation edges")
    edges.add_argument("id", nargs="?", help="filter by a parent or child thread ID")
    read = sub.add_parser("read", help="print conversational text for one thread")
    read.add_argument("id")
    read.add_argument("--source", choices=("antigravity", "grok", "codex", "zcode"), help="read an explicit native ID directly")
    read.add_argument("--merge", action="store_true", help="merge consecutive same-role text chunks")
    sessions = sub.add_parser("sessions", help="list or search native local sessions without reading message bodies")
    sessions.add_argument("--source", required=True, choices=("antigravity", "grok", "codex"))
    sessions.add_argument("--query", help="case-insensitive filter on session ID, title, or workspace")
    sessions.add_argument("--cwd", help="filter sessions by working directory (grok, antigravity)")
    sessions.add_argument("--limit", type=int, default=10, help="maximum sessions to return (1-100, default 10)")
    args = parser.parse_args()
    host = args.host_dir.expanduser().resolve()
    roots = {k: p.expanduser().resolve() for k, p in (
        ("antigravity", args.agy_home), ("grok", args.grok_home), ("codex", args.codex_home),
        ("zcode", args.zcode_home))}
    if args.command == "sessions":
        limit = min(100, max(1, args.limit))
        if args.source == "grok":
            rows = grok_sessions(roots["grok"], query=args.query, cwd=args.cwd, limit=limit)
        elif args.source == "codex":
            rows = codex_sessions(roots["codex"], query=args.query, limit=limit)
        else:
            rows = antigravity_sessions(roots["antigravity"], query=args.query, cwd=args.cwd, limit=limit)
        return dict(source=args.source, sessions=rows)
    if args.command == "read" and args.source:
        row = dict(id=args.id, nativeId=args.id, origin="native", provider=args.source)
        return read_result(None, row, roots, merge=args.merge)
    catalog = Catalog(host)
    if args.command == "list":
        return dict(threads=list(catalog.rows.values()), issues=catalog.issues)
    if args.command == "relations":
        return dict(relations=[e for e in catalog.edges if args.id is None or args.id in (e["parent"], e["child"])],
                    issues=catalog.issues)
    if args.command == "read":
        return read_result(catalog, catalog.lookup(args.id), roots, merge=args.merge)
    return catalog.summary()


if __name__ == "__main__":
    try:
        output = cli()
    except (HistoryError, ValueError, OSError, RecursionError) as error:
        reason = str(error) if isinstance(error, HistoryError) else "unreadable_or_invalid_data"
        output = dict(availability="unavailable", reason=reason)
    try:
        print(json.dumps(output, ensure_ascii=True))
    except BrokenPipeError:
        sys.exit(1)
    sys.exit(2 if output.get("availability") == "unavailable" else 0)
