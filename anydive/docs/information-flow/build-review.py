#!/usr/bin/env python3
"""Build a PRIVATE read-only review bundle. Never put manifests or output in Git.

The manifest lists reports (path + provenance), and curated cases with an exact
session, traceIds and interactionIds. Annotations are separate from raw records.
Pairing is ONLY session + traceId; event membership is session + interactionId
(or explicit recordSequence). No proximity matching, synthesized responses or
reconstructed HTTP/media. Repeated identical records retain all source labels.
"""

import argparse
import gzip
import json
import os
from collections import Counter
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]


def canonical(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False)


def build(manifest):
    reports, records, frames = [], {}, {}
    for report in manifest["reports"]:
        path = Path(report["path"])
        raw = gzip.decompress(path.read_bytes()) if path.suffix == ".gz" else path.read_bytes()
        data = json.loads(raw)
        label = report["id"]
        if any(r["id"] == label for r in reports):
            raise ValueError("Duplicate report id")
        reports.append({
            "id": label, "provenance": report["provenance"],
            "build": data.get("build"), "version": data.get("version"),
            "platform": data.get("platform"), "arch": data.get("arch"),
            "osVersion": data.get("osVersion"),
            "events": dict(Counter(r["event"] for r in data["records"])),
            "range": [min((r["time"] for r in data["records"]), default=None),
                      max((r["time"] for r in data["records"]), default=None)],
        })
        for r in data["records"]:
            entry = records.setdefault(canonical(r), {"record": r, "sources": []})
            entry["sources"].append(label)
        for f in data.get("frames", []):
            entry = frames.setdefault(canonical(f), {"frame": f, "sources": []})
            entry["sources"].append(label)
    pairs = {}
    for entry in records.values():
        r = entry["record"]
        if r.get("event") != "model-payload":
            continue
        if r.get("session") is None or r.get("traceId") is None:
            continue  # Never invent identity for an orphan.
        key = (r["session"], r["traceId"])
        p = pairs.setdefault(key, {"requests": [], "responses": [], "sources": []})
        p["requests" if r.get("state") == "request" else "responses"].append(r)
        p["sources"] = sorted(set(p["sources"] + entry["sources"]))
    cases = []
    for spec in manifest["cases"]:
        case = {k: spec[k] for k in ["id", "title", "summary", "facts", "hypotheses", "gaps"]}
        case["focusTrace"] = spec.get("focusTrace")
        case["streams"] = spec.get("streams", [])
        case["bottlenecks"] = spec.get("bottlenecks", [])
        case["requests"] = []
        for trace in spec["traceIds"]:
            p = pairs.get((spec["session"], trace), {})
            if len(p.get("requests", [])) != 1:
                raise ValueError(f"Case {spec['id']}: trace {trace} has missing/conflicting requests")
            case["requests"].append({"request": p["requests"][0],
                                     "responses": sorted(p["responses"], key=lambda r: r["time"]),
                                     "sources": p["sources"]})
        # A rejected microphone turn may never reach the model. Keep it as an
        # explicitly event-only case rather than inventing a POST for it.
        if not case["requests"] and not spec.get("eventOnly"):
            raise ValueError("A request-free case must explicitly declare eventOnly")
        case["eventOnly"] = spec.get("eventOnly", False)
        case["requests"].sort(key=lambda p: (p["request"]["time"], p["request"].get("recordSequence", 0)))
        case["events"] = [e for e in records.values()
                          if e["record"].get("event") != "model-payload"
                          and e["record"].get("session") == spec["session"]
                          and (e["record"].get("interactionId") in spec.get("interactionIds", [])
                               or e["record"].get("recordSequence") in spec.get("recordSequences", []))]
        case["events"].sort(key=lambda e: (e["record"]["time"], e["record"].get("recordSequence", 0)))
        if not case["requests"] and not case["events"]:
            raise ValueError("An event-only case must retain actual records")
        case["frames"] = [e for e in frames.values()
                          if e["frame"].get("session") == spec["session"]
                          and e["frame"].get("frame") in spec.get("frameIds", [])]
        case["frames"].sort(key=lambda e: e["frame"]["time"])
        cases.append(case)
    return {"schema": 1, "description": manifest["description"],
            "boundary": manifest["boundary"], "reports": reports, "cases": cases}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    output = Path(args.output).resolve()
    if output.is_relative_to(REPO):
        parser.error("Private data must not be written into this repository")
    os.umask(0o077)
    manifest = json.loads(Path(args.manifest).read_text())
    bundle = build(manifest)
    fd = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w") as stream:
            json.dump(bundle, stream, ensure_ascii=False)
    except BaseException:
        # fdopen owns the descriptor once created.
        raise
    print(f"Built {len(bundle['cases'])} cases from {len(bundle['reports'])} reports; private output only")


if __name__ == "__main__":
    main()
