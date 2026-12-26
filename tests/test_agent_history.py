import json
from pathlib import Path
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "src/agent_runtime/scripts/history.py"


class HistoryTest(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.host = self.root / "host"

    def run_cli(self, *args, code=0):
        result = subprocess.run(
            [sys.executable, "-B", str(SCRIPT), "--host-dir", str(self.host),
             "--agy-home", str(self.root / "agy"), "--grok-home", str(self.root / "grok"),
             "--codex-home", str(self.root / "codex"), *args],
            text=True, capture_output=True, check=False,
        )
        self.assertEqual(result.stderr, "")
        self.assertEqual(result.returncode, code, result.stdout)
        return json.loads(result.stdout)

    def write(self, path, value, *, lines=False):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("\n".join(map(json.dumps, value)) + "\n" if lines else json.dumps(value))
        return path

    def mapping(self, key="host-1", native="native-1", provider="antigravity", **extra):
        data = dict(formatVersion=1, hostThreadId=key, harnessId=provider, archived=True,
                    nativeSessionRef=dict(formatVersion=1, harnessId=provider, nativeSessionId=native))
        return self.write(self.host / "mapping-store/threads" / (key + ".json"), {**data, **extra})

    def edge(self):
        self.write(self.host / "mapping-store/delegations/edge.json",
                   dict(formatVersion=1, delegationId="edge", parentHostThreadId="external:parent",
                        childHostThreadId="host-1", sourceHarnessId="codex", targetHarnessId="antigravity",
                        taskDigest="private task"))

    def cache(self, key="host-1", native="native-1"):
        return self.write(self.host / "antigravity-history" / (key + ".json"), dict(
            formatVersion=1, nativeSessionId=native, turns=[
                dict(input=[dict(type="text", text="问题")], items=[
                    dict(item=dict(type="reasoning", text="private")),
                    dict(item=dict(type="commandExecution", output="private")),
                    dict(item=dict(type="agentMessage", text="回答"))])]))

    def transcript(self, steps, filename="transcript_full.jsonl"):
        return self.write(self.root / "agy/brain/native-1/.system_generated/logs" / filename, steps, lines=True)

    def test_catalog_and_graph_never_need_bodies(self):
        self.mapping(title="private title", forkSource={"hostThreadId": "fork-origin"})
        self.edge()
        self.cache().write_bytes(b"unreadable private body")
        self.cache("orphan")
        summary = self.run_cli()
        self.assertEqual(summary["origins"], dict(mapping=1, relation=1, cache_filename=1))
        self.assertEqual(summary["delegations"], 1)
        self.assertNotIn("host-1", json.dumps(summary))
        rows = self.run_cli("list")
        self.assertNotIn("private", json.dumps(rows))
        row = next(r for r in rows["threads"] if r["id"] == "host-1")
        self.assertTrue(row["archived"])
        self.assertEqual(row["forkedFrom"], "fork-origin")
        self.assertEqual(self.run_cli("relations", "external:parent"), self.run_cli("relations", "host-1"))
        self.assertEqual(self.run_cli("relations", "fork-origin")["relations"], [])
        self.assertEqual(self.run_cli("read", "host-1", code=2)["reason"], "unreadable_or_invalid_data")

    def test_host_native_and_orphan_cache_ids(self):
        self.mapping()
        self.cache()
        self.cache("orphan", "other-native")
        expected = [dict(role="user", text="问题"), dict(role="assistant", text="回答")]
        for key in ("host-1", "native-1", "orphan"):
            with self.subTest(key=key):
                result = self.run_cli("read", key)
                self.assertEqual(result["messages"], expected)
                self.assertEqual(result["source"], "host_antigravity_cache")
                self.assertEqual(result["availability"], "available")

    def test_reject_mismatched_and_ambiguous_ids(self):
        self.mapping()
        self.cache(native="other-native")
        self.assertEqual(self.run_cli("read", "host-1", code=2)["reason"], "cache_identity_mismatch")
        self.mapping("host-2")
        self.assertEqual(self.run_cli("read", "native-1", code=2)["reason"], "ambiguous_native_id")
        self.mapping(nativeSessionRef={"formatVersion": 2, "nativeSessionId": "native-1"})
        self.assertEqual(self.run_cli("read", "host-1", code=2)["reason"], "unverified_native_reference")

    def test_unknown_provider_version_and_missing(self):
        self.mapping(provider="future-agent")
        result = self.run_cli("read", "host-1", code=2)
        self.assertEqual((result["provider"], result["reason"]), ("future-agent", "unsupported_provider"))
        self.mapping(formatVersion=8)
        self.cache()
        self.assertEqual(self.run_cli("summary")["issues"], {"unknown_mapping_version": 1})
        self.assertEqual(self.run_cli("read", "host-1", code=2)["reason"], "conflicting_or_invalid_mapping")
        self.assertEqual(self.run_cli("read", "nonexistent", code=2)["reason"], "id_not_indexed")

    def test_native_transcript_full_compact_and_partial(self):
        self.mapping()
        steps = [dict(type="USER_INPUT", source="USER_EXPLICIT", content="old question"),
                 dict(type="SYSTEM_MESSAGE", source="SYSTEM", content="private"),
                 dict(type="PLANNER_RESPONSE", source="MODEL", thinking="private", content="answer")]
        self.transcript(steps[:1], "transcript.jsonl")
        full = self.transcript(steps)
        result = self.run_cli("read", "host-1")
        self.assertEqual(result["source"], "transcript_full.jsonl")
        self.assertEqual(result["roles"], {"user": 1, "assistant": 1})
        self.assertNotIn("private", json.dumps(result))
        self.assertEqual(self.run_cli("read", "native-1", "--source", "antigravity")["messages"], result["messages"])
        full.unlink()
        result = self.run_cli("read", "native-1")
        self.assertTrue(result["possiblyTruncated"])
        self.assertEqual(result["availability"], "partial")

    def test_database_alone_and_empty_files_do_not_prove_text(self):
        self.mapping()
        self.write(self.root / "agy/conversations/native-1.db", {})
        self.assertEqual(self.run_cli("read", "native-1", code=2)["reason"], "native_database_without_transcript")
        self.transcript([dict(type="PLANNER_RESPONSE", source="MODEL", thinking="private")])
        self.assertEqual(self.run_cli("read", "native-1", code=2)["reason"], "no_supported_message_text")

    def test_grok_preserves_chunks_and_requires_session_identity(self):
        self.mapping(provider="grok")
        path = self.root / "grok/sessions/project/native-1/updates.jsonl"
        def update(kind, text):
            return dict(method="session/update", params=dict(sessionId="native-1",
                        update=dict(sessionUpdate=kind, content=dict(type="text", text=text))))
        records = [update("user_message_chunk", "hello"), update("agent_thought_chunk", "private"),
                   update("agent_message_chunk", "a"), update("agent_message_chunk", " "), update("agent_message_chunk", "b")]
        self.write(path, records, lines=True)
        self.assertEqual([m["text"] for m in self.run_cli("read", "host-1")["messages"]], ["hello", "a", " ", "b"])
        self.write(self.root / "grok/sessions/second/native-1/updates.jsonl", records, lines=True)
        self.assertEqual(self.run_cli("read", "host-1", code=2)["reason"], "ambiguous_native_files")
        path.unlink()
        records[-1]["params"]["sessionId"] = "wrong"
        self.write(self.root / "grok/sessions/second/native-1/updates.jsonl", records, lines=True)
        self.assertEqual(self.run_cli("read", "host-1", code=2)["reason"], "grok_identity_mismatch")

    def test_codex_archived_and_live_rollout_check_header_and_visible_items(self):
        def event(payload):
            return dict(type="event_msg", payload=payload)
        records = [dict(type="session_meta", payload=dict(id="native-1")),
                   event(dict(type="user_message", message="q")),
                   event(dict(type="item_completed", thread_id="native-1", item=dict(
                       type="AgentMessage", content=[dict(type="Text", text="answer")]))),
                   event(dict(type="item_completed", thread_id="another", item=dict(
                       type="UserMessage", content=[dict(type="text", text="private")]))),
                   dict(type="response_item", payload=dict(type="message", role="developer", content="private"))]
        archive = self.write(self.root / "codex/archived_sessions/rollout-date-native-1-suffix.jsonl", records, lines=True)
        self.assertEqual(self.run_cli("read", "native-1", "--source", "codex")["roles"], {"user": 1, "assistant": 1})
        live = self.root / "codex/sessions/2026/01/01/rollout-date-native-1.jsonl"
        self.write(live, records, lines=True)
        self.assertEqual(self.run_cli("read", "native-1", "--source", "codex", code=2)["reason"], "ambiguous_native_files")
        archive.unlink()
        records[0]["payload"]["id"] = "another"
        self.write(live, records, lines=True)
        self.assertEqual(self.run_cli("read", "native-1", "--source", "codex", code=2)["reason"], "no_matching_codex_rollout")

    def test_zcode_offline_visible_parts_are_scoped_and_ordered(self):
        self.mapping(native="session-a", provider="zcode")
        root = self.root / "zcode"
        folder = root / "cli/db"
        folder.mkdir(parents=True)
        path = folder / "db.sqlite"
        db = sqlite3.connect(path)
        self.addCleanup(db.close)
        db.executescript("""
            CREATE TABLE session(id TEXT);
            CREATE TABLE message(id TEXT, session_id TEXT, sequence INTEGER, data TEXT);
            CREATE TABLE part(id TEXT, message_id TEXT, session_id TEXT, sequence INTEGER, data TEXT);
            INSERT INTO session VALUES ('session-a'), ('session-b'), ('empty');
        """)

        def add(session, mid, seq, role, kind, parts, *, visible=True, synthetic=False):
            origin = "real_user" if role == "user" else "agent_runtime"
            meta = {"role": role, "synthetic": synthetic, "semantics": {
                "origin": origin, "kind": kind, "uiVisibility": "visible",
                "transcriptVisibility": "visible" if visible else "hidden"}}
            db.execute("INSERT INTO message VALUES (?,?,?,?)", (mid, session, seq, json.dumps(meta)))
            for index, body in reversed(list(enumerate(parts))):
                db.execute("INSERT INTO part VALUES (?,?,?,?,?)",
                           (mid + str(index), mid, session, index, json.dumps(body)))

        answered = [dict(type="reasoning", text="private"), dict(type="text", text="A"), dict(type="text", text="B")]
        add("session-a", "a", 5, "assistant", "assistant_response", answered)
        add("session-a", "q", 2, "user", "user_prompt", [dict(type="text", text="Q")])
        add("session-a", "sys", 3, "user", "user_prompt", [dict(type="text", text="private")], synthetic=True)
        add("session-a", "hidden", 4, "assistant", "assistant_response", [dict(type="text", text="private")], visible=False)
        add("session-a", "err", 6, "assistant", "assistant_response", [
            dict(type="step-start"), dict(type="text", text="private", synthetic=True),
            dict(type="text", text="private", ignored=True)])
        # Even re-used message identifiers must not join to another chat's parts.
        add("session-b", "a", 0, "user", "user_prompt", [dict(type="text", text="other")])
        db.commit()
        db.close()
        before = (path.stat().st_mtime_ns, path.read_bytes(), set(folder.iterdir()))
        args = ("--zcode-home", str(root), "read")
        result = self.run_cli(*args, "host-1")
        self.assertEqual(result["messages"], [{"role": "user", "text": "Q"}, {"role": "assistant", "text": "A"},
                                               {"role": "assistant", "text": "B"}])
        self.assertEqual(result["source"], "zcode_sqlite")
        self.assertEqual(self.run_cli(*args, "session-a", "--source", "zcode")["messages"], result["messages"])
        self.assertEqual(self.run_cli(*args, "session-b", "--source", "zcode")["availability"], "partial")
        self.assertEqual(self.run_cli(*args, "empty", "--source", "zcode", code=2)["reason"], "no_supported_message_text")
        self.assertEqual(self.run_cli(*args, "missing", "--source", "zcode", code=2)["reason"], "zcode_session_missing")
        self.assertEqual(before, (path.stat().st_mtime_ns, path.read_bytes(), set(folder.iterdir())))
        path.with_name("db.sqlite-wal").write_bytes(b"unmerged")
        self.assertEqual(self.run_cli(*args, "host-1", code=2)["reason"], "zcode_snapshot_not_settled")

    def test_directory_boundaries_and_no_writes(self):
        self.mapping(native="../escape")
        self.assertEqual(self.run_cli("read", "host-1", code=2)["reason"], "unverified_native_reference")
        self.assertEqual(self.run_cli("read", "../escape", "--source", "antigravity", code=2)["reason"], "native_id_unknown")
        real = self.root / "other/native-1/.system_generated/logs/transcript_full.jsonl"
        self.write(real, [dict(type="USER_INPUT", source="USER_EXPLICIT", content="private")], lines=True)
        (self.root / "agy").mkdir()
        (self.root / "agy/brain").symlink_to(self.root / "other", target_is_directory=True)
        self.assertEqual(self.run_cli("read", "native-1", "--source", "antigravity", code=2)["reason"], "native_transcript_missing")
        self.mapping()
        self.cache()
        def snapshot():
            return {str(p): (p.stat().st_mtime_ns, p.stat().st_size) for p in self.root.rglob("*")}
        before = snapshot()
        self.run_cli("summary")
        self.run_cli("read", "host-1")
        self.assertEqual(before, snapshot())

    def test_sessions_lists_and_filters_native_grok_codex_and_antigravity_without_writes(self):
        # 1. Native Grok summaries + updates.jsonl (--merge check)
        proj_a = self.root / "proj-a"
        proj_b = self.root / "proj-b"
        proj_a.mkdir()
        proj_b.mkdir()
        self.write(self.root / "grok/sessions/projA/grok-1/summary.json", dict(
            info=dict(id="grok-1", cwd=str(proj_a)), session_summary="Fix auth flow",
            created_at="2026-12-20T10:00:00Z", last_active_at="2026-12-21T10:00:00Z",
            current_model_id="grok-4.7", num_chat_messages=4,
        ))
        self.write(self.root / "grok/sessions/projB/grok-2/summary.json", dict(
            info=dict(id="grok-2", cwd=str(proj_b)), session_summary="Design sidebar",
            created_at="2026-12-22T10:00:00Z", last_active_at="2026-12-23T10:00:00Z",
            current_model_id="grok-4.7", num_chat_messages=2,
        ))
        self.write(self.root / "grok/sessions/projA/grok-1/updates.jsonl", [
            dict(method="session/update", params=dict(sessionId="grok-1", update=dict(
                sessionUpdate="user_message_chunk", content=dict(type="text", text="hi")))),
            dict(method="session/update", params=dict(sessionId="grok-1", update=dict(
                sessionUpdate="agent_message_chunk", content=dict(type="text", text="hel")))),
            dict(method="session/update", params=dict(sessionId="grok-1", update=dict(
                sessionUpdate="agent_message_chunk", content=dict(type="text", text="lo")))),
        ], lines=True)
        # Symlink outside root must be ignored.
        outside = self.write(self.root / "outside/summary.json", dict(info=dict(id="evil", cwd=str(proj_a))))
        (self.root / "grok/sessions/projA/evil").mkdir(parents=True)
        (self.root / "grok/sessions/projA/evil/summary.json").symlink_to(outside)

        # 2. Native Codex session_index.jsonl (with duplicate ID updated later)
        self.write(self.root / "codex/session_index.jsonl", [
            dict(id="cx-1", thread_name="Old title", updated_at="2026-12-20T00:00:00Z"),
            dict(id="cx-2", thread_name="Refactor router", updated_at="2026-12-21T00:00:00Z"),
            dict(id="cx-1", thread_name="Auth audit final", updated_at="2026-12-22T00:00:00Z"),
        ], lines=True)

        # 3. Native Antigravity conversation_summaries.db
        agy_db = self.root / "agy/conversation_summaries.db"
        agy_db.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(agy_db)
        self.addCleanup(db.close)
        db.executescript("""
            CREATE TABLE conversation_summaries(
                conversation_id TEXT, title TEXT, preview TEXT, last_modified_time TEXT, workspace_uris TEXT
            );
            INSERT INTO conversation_summaries VALUES
                ('ag-1', 'Auth review', 'preview text', '2026-12-21T00:00:00Z', '["file:///proj-a"]'),
                ('ag-2', 'UI polish', 'other', '2026-12-23T00:00:00Z', '["file:///proj-b"]');
        """)
        db.commit()
        db.close()

        def snapshot():
            return {str(p): (p.stat().st_mtime_ns, p.stat().st_size) for p in self.root.rglob("*") if not p.is_symlink()}
        before = snapshot()

        all_grok = self.run_cli("sessions", "--source", "grok")
        self.assertEqual([r["id"] for r in all_grok["sessions"]], ["grok-2", "grok-1"])
        self.assertEqual([r["id"] for r in self.run_cli("sessions", "--source", "grok", "--cwd", str(proj_a))["sessions"]], ["grok-1"])
        self.assertEqual([r["id"] for r in self.run_cli("sessions", "--source", "grok", "--query", "auth")["sessions"]], ["grok-1"])

        merged = self.run_cli("read", "grok-1", "--source", "grok", "--merge")
        self.assertEqual(merged["messages"], [dict(role="user", text="hi"), dict(role="assistant", text="hello")])

        all_codex = self.run_cli("sessions", "--source", "codex")
        self.assertEqual([(r["id"], r["title"]) for r in all_codex["sessions"]],
                         [("cx-1", "Auth audit final"), ("cx-2", "Refactor router")])
        self.assertEqual([r["id"] for r in self.run_cli("sessions", "--source", "codex", "--query", "router")["sessions"]], ["cx-2"])

        all_agy = self.run_cli("sessions", "--source", "antigravity")
        self.assertEqual([r["id"] for r in all_agy["sessions"]], ["ag-2", "ag-1"])
        self.assertEqual([r["id"] for r in self.run_cli("sessions", "--source", "antigravity", "--query", "auth")["sessions"]], ["ag-1"])

        self.assertEqual(before, snapshot())


if __name__ == "__main__":
    unittest.main()
