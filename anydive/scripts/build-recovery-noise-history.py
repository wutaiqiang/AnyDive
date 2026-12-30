"""Extract an allowlisted fixture from locally downloaded private reports.

Usage: python scripts/build-recovery-noise-history.py PRIVATE_DIRECTORY OUTPUT
PRIVATE_DIRECTORY contains stratified.json and <commit>.json report files.
Raw screenshots, model payloads, recipient names and URLs are never exported.
"""

import collections
import hashlib
import json
import pathlib
import re
import sys


def digest(data):
    return hashlib.sha256(data).hexdigest()


def category(row):
    detail = row.get("detail", "")
    if "one JSON string" in detail:
        return "text-quoting"
    if "legacy commands or typed actions" in detail:
        return "schema-mixing"
    if any(s in detail for s in ("integers within", "coordinates with commas", "normalized coordinates")):
        return "invalid-parameters"
    if "same action batch" in detail or "same control" in detail or "same shortcut" in detail:
        return "repeated-method"
    if "not verified by grounding" in detail:
        return "grounding-conflict"
    if "scroll delta" in detail or "one small scroll" in detail or "wheel produced" in detail:
        return "scroll-no-progress"
    if "foreground changed" in detail or "page or foreground changed" in detail:
        return "stale-surface"
    if "invalid response" in detail.lower():
        return "invalid-model-response"
    if "returned 402" in detail:
        return "provider-nonretryable"
    if row.get("loopLane") == "supervision" and row.get("loopState") in ("unavailable", "discarded", "cancelled"):
        return "supervision-" + row["loopState"]
    if row.get("event") == "task" and row.get("reason") in ("recovery-no-new-route", "recovery-review-unavailable"):
        return row["reason"]
    return None


root, output = map(pathlib.Path, sys.argv[1:])
reports = json.loads((root / "stratified.json").read_text())
unique, sources = {}, []
for report in reports:
    raw = (root / (report["sha"] + ".json")).read_bytes()
    data = json.loads(raw)
    sources.append({"commit": report["sha"], "reportSha256": digest(raw),
                    "uploadedAt": report["commit"]["committer"]["date"],
                    "buildRevision": data.get("build", {}).get("revision") or "unrecorded"})
    for row in data["records"]:
        if not "2026-12-23T16:00:00Z" <= row.get("time", "") <= "2026-12-30T15:59:59Z":
            continue
        key = digest(json.dumps(row, sort_keys=True, ensure_ascii=False).encode())
        unique.setdefault(key, (row, sources[-1]))

groups = collections.defaultdict(list)
commands = {}
# Entire lines retained only for public query/numeric commands. Expected
# outcomes below come from the protocol contract, not today's parser output.
contracts = {
    "type 中国": "reject", "click 1029,146": "reject", "move 393,1036": "reject",
    "inspect 760,640,600,200": "reject", "click 1108,527": "reject",
    "scroll 170,539 -340": "accept", "scroll 520,730,482": "accept",
    "scroll 0,400": "accept-horizontal",
}
for record_hash, (row, source) in unique.items():
    kind = category(row)
    ref = {"time": row["time"], "recordSha256": record_hash, "reportCommit": source["commit"]}
    if kind:
        entry = {**ref, "category": kind}
        for key in ("event", "state", "loopState", "frame", "completed", "requested", "recordSequence"):
            if key in row:
                entry[key] = row[key]
        groups[kind].append(entry)
    for line in row.get("commands", "").replace("\\n", "\n").splitlines():
        if line in contracts:
            commands.setdefault(line, {**ref, "command": line, "expected": contracts[line],
                                       "boundary": "Exact allowlisted line; not the whole original batch"})

selected = []
for kind, entries in sorted(groups.items()):
    entries.sort(key=lambda row: row["time"])
    for i in sorted({0, len(entries) // 2, len(entries) - 1}):
        selected.append(entries[i])
fixture = {
    "schema": 1,
    "window": {"timezone": "Asia/Shanghai", "from": "2026-12-24", "through": "2026-12-30"},
    "sampling": "Three uploads per Beijing day: first, middle and last of available upload history. Rolling reports overlap; records deduplicated by content hash. This is a stratified sample, not the week's complete traffic.",
    "reports": sources, "uniqueRecordsInWindow": len(unique),
    "categoryCountsInSample": dict(sorted((k, len(v)) for k, v in groups.items())),
    "events": selected, "commands": list(commands.values()),
    "boundaries": ["No screenshots, raw model payloads, recipient identities or private URLs.",
                   "Historical failures select disturbance families; synthetic combinations are not historical timings or success rates.",
                   "Some commands rejected by older builds are now intentionally supported; current contract decides acceptance."]
}
output.write_text(json.dumps(fixture, ensure_ascii=False, indent=2) + "\n")
print(json.dumps({"reports": len(sources), "records": len(unique), "categories": len(groups),
                  "selectedEvents": len(selected), "commands": len(commands)}))
