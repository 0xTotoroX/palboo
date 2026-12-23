"""只读查 Antigravity 桌面端索引和指定会话的可见消息。"""

import argparse
from collections import Counter, deque
from contextlib import closing
from datetime import datetime
import json
from pathlib import Path
import sqlite3
import sys
from uuid import UUID

ROOT = Path.home() / ".gemini/antigravity"


def candidates(query, body):
    # 全文索引按块存放，标题可能为空。回到会话表取标题并去重。
    if body:
        condition = """conversation_id IN (
            SELECT conversation_id FROM conversations_fts WHERE conversations_fts MATCH ?
        )"""
        value = '"' + query.replace('"', '""') + '"'
    else:
        condition = """instr(lower(title), lower(?1)) OR instr(lower(preview), lower(?1))
                       OR instr(lower(workspace_uris), lower(?1))"""
        value = query
    uri = (ROOT / "conversation_summaries.db").as_uri() + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True)) as db:
        return db.execute(f"""SELECT conversation_id, title, last_modified_time
            FROM conversation_summaries WHERE {condition}
            ORDER BY last_modified_time DESC LIMIT 10""", (value,)).fetchall()


def local_time(stamp):
    return datetime.fromisoformat(stamp.replace("Z", "+00:00")).astimezone().isoformat(timespec="seconds")


def visible(row):
    text = row.get("content")
    if not isinstance(text, str) or not text.strip():
        return None
    if row["type"] == "USER_INPUT" and row.get("source") == "USER_EXPLICIT":
        before, start, request = text.partition("<USER_REQUEST>")
        if not start or before.strip():
            return None
        text, end, _ = request.rpartition("</USER_REQUEST>")
        if not end:
            if "content" not in row.get("truncated_fields", []):
                return None
            text = request.partition("<ADDITIONAL_METADATA>")[0]
        text = text.removeprefix("\n").removesuffix("\n")
        role = "user"
    elif row["type"] == "PLANNER_RESPONSE" and row.get("source") == "MODEL":
        role = "assistant"
    else:
        return None
    return dict(step=row["step_index"], time=local_time(row["created_at"]), role=role,
                text=text, truncated="content" in row.get("truncated_fields", []))


def messages(cid):
    logs = ROOT / "brain" / str(UUID(cid)) / ".system_generated/logs"
    full, brief = logs / "transcript_full.jsonl", logs / "transcript.jsonl"
    if not full.is_file() and not brief.is_file():
        raise SystemExit("只找到会话线索，未找到本地原文日志。")
    # 两份日志可能异步更新。同一 step 可重复，按时间、编号、角色及出现顺序配对。
    rows = {}
    for path in (brief, full):
        if not path.is_file():
            continue
        seen = Counter()
        with path.open(encoding="utf-8") as stream:
            for line in stream:
                try:
                    row = json.loads(line)
                    message = visible(row)
                except json.JSONDecodeError:
                    print(f"{path.name} 有未写完或无法解析的行，结果可能不全。", file=sys.stderr)
                    continue
                if message:
                    identity = (row["created_at"], message["step"], message["role"])
                    seen[identity] += 1
                    key = (*identity, seen[identity])
                    if key not in rows or not message["truncated"]:
                        rows[key] = dict(message, log=path.name)
    for key in sorted(rows):
        yield rows[key]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("query", help="标题片段、工作区、会话 UUID 或配合 --body 的正文短语")
    parser.add_argument("--body", action="store_true", help="按全文索引定位候选")
    select = parser.add_mutually_exclusive_group()
    select.add_argument("--last", action="store_true", help="读取最近的可见消息")
    select.add_argument("--text", help="在可见正文里找原话")
    select.add_argument("--step", type=int, help="只取指定 step 的原文")
    parser.add_argument("--limit", type=int, default=4, help="最多返回多少条消息，默认 4")
    args = parser.parse_args()
    if not args.query.strip() or args.limit < 1 or (args.text is not None and not args.text.strip()):
        parser.error("查询不可为空，条数须为正数。")
    try:
        cid = str(UUID(args.query))
    except ValueError:
        cid = None
    read = args.last or args.text is not None or args.step is not None
    if not cid or args.body:
        hits = candidates(args.query, args.body)
        if not hits:
            raise SystemExit("索引未命中。可换短关键词、用 --body 或给出会话 UUID。")
        for cid, title, stamp in hits:
            print(json.dumps(dict(id=cid, title=title, updated=local_time(stamp)), ensure_ascii=False))
        if not read:
            return
        if len(hits) != 1:
            raise SystemExit("命中多个会话，未读取正文。请按标题和时间选定 UUID。")
    elif not read:
        parser.error("按 UUID 读取请加 --last、--text 或 --step。")

    found = deque(maxlen=args.limit)
    for message in messages(cid):
        if args.step is not None and message["step"] != args.step:
            continue
        if args.text and args.text.casefold() not in message["text"].casefold():
            continue
        found.append(message)
    if not found:
        raise SystemExit("可见消息中未匹配到原文，请检查日志是否齐全。")
    for message in found:
        print(json.dumps(message, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except (OSError, sqlite3.Error, ValueError, KeyError) as error:
        sys.exit(f"读取失败，请核对本机索引和日志格式。{error}")
