const { createHash } = require("node:crypto");
const hash = (s) => createHash("sha256").update(s).digest("hex").slice(0, 24);

function transform(materials, operations, limit) {
  let records = materials.flatMap((r) => {
    let value;
    try {
      value = JSON.parse(r.value);
    } catch {
      value = { value: r.value };
    }
    const rows = Array.isArray(value)
      ? value
      : Array.isArray(value?.records)
        ? value.records
        : [value];
    return rows.map((v) => ({
      ...(v && typeof v === "object" && !Array.isArray(v)
        ? v
        : { value: typeof v === "string" ? v : JSON.stringify(v) }),
      // Provenance is host-owned, never inherited from page/model data.
      inputs: [{ key: r.key, version: r.version }],
    }));
  });
  if (records.length > 256)
    throw Error(
      "Input exceeds bounded transform size; choose fewer retained keys.",
    );
  let formatted;
  for (const [i, o] of operations.entries()) {
    if (o.op === "filter")
      records = records.filter((r) =>
        String(r[o.field] ?? "").includes(o.value),
      );
    else if (o.op === "dedupe") {
      const seen = new Map();
      records = records.filter((r) => {
        // Missing fields are not equal values; preserve them for the planner.
        if (r[o.field] == null) return true;
        const value = r[o.field];
        if (!seen.has(value)) {
          seen.set(value, r);
          return true;
        }
        const inputs = seen.get(value).inputs;
        for (const input of r.inputs)
          if (
            !inputs.some(
              (v) => v.key === input.key && v.version === input.version,
            )
          )
            inputs.push(input);
        return false;
      });
    } else if (o.op === "sort")
      records.sort((a, b) => {
        const x = String(a[o.field] ?? ""),
          y = String(b[o.field] ?? "");
        return (x < y ? -1 : x > y ? 1 : 0) * (o.value === "desc" ? -1 : 1);
      });
    else if (o.op === "format") {
      if (i !== operations.length - 1)
        throw Error("format must be the last operation.");
      formatted = records
        .slice(0, limit)
        .map((r) =>
          o.value.replace(/\{(title|url|text|value)\}/gu, (_, k) =>
            String(r[k] ?? ""),
          ),
        )
        .join("\n");
    }
  }
  return {
    value: formatted ?? JSON.stringify({ records: records.slice(0, limit) }),
    count: Math.min(limit, records.length),
    truncated: records.length > limit,
  };
}

async function run(args, { bus, token, env, signal, check, frame }) {
  const started = performance.now();
  const receipt = {
    capability:
      args.action === "transform" ? "data.transform" : "browser.collect",
    frame,
  };
  const report = (state, more = {}) => {
    try {
      env.diagnose?.("task-feedback", {
        taskPhase: "capability",
        capability: receipt.capability,
        state,
        ...token,
        durationMs: Math.round(performance.now() - started),
        ...more,
      });
    } catch {} // Diagnostics cannot revoke already retained results.
  };
  let finalStatus = "cancelled";
  const done = (value) => {
    finalStatus = value.status;
    return value;
  };
  signal.throwIfAborted();
  check();
  report("started");
  try {
    if (args.action === "transform") {
      const materials = [...new Set(args.keys)].map(
        (key) => bus.taskMaterials(token, key)?.items[0],
      );
      if (materials.some((r) => !r))
        return done({
          ...receipt,
          status: "unavailable",
          reason: "missing-material-key",
        });
      const result = transform(materials, args.operations, args.limit);
      if (!result.count)
        return done({
          ...receipt,
          status: "empty",
          count: 0,
          reason: "no-matching-records",
        });
      if (!result.value.trim())
        throw Error(
          "Format produced empty output; retained input is unchanged.",
        );
      signal.throwIfAborted();
      check();
      // Only these inputs are dependencies. Unrelated material additions do
      // not revoke deterministic work or cancel a prepared desktop action.
      if (
        materials.some(
          (r) =>
            bus.taskMaterials(token, r.key)?.items[0]?.version !== r.version,
        )
      )
        return done({
          ...receipt,
          status: "unavailable",
          reason: "input-material-changed",
        });
      const row = bus.putTaskMaterial(
        { key: args.key, value: result.value },
        {
          source: "derived",
          frame,
          provenance: {
            inputs: materials.map(({ key, version }) => ({ key, version })),
          },
        },
        token,
      );
      if (!row)
        return done({
          ...receipt,
          status: "unavailable",
          reason: "stale-goal",
        });
      report("stored", { materialKey: row.key, materialVersion: row.version });
      return done({
        ...receipt,
        status: "stored",
        key: row.key,
        version: row.version,
        ...result,
        durationMs: Math.round(performance.now() - started),
      });
    }
    const sample = await env.collectBrowserTask?.({
      kind: args.action === "collect_links" ? "links" : "page",
      limit: args.limit,
      signal,
    });
    signal.throwIfAborted();
    check();
    if (!sample || !["collected", "partial"].includes(sample.status))
      return done({
        ...receipt,
        status: "unavailable",
        reason: sample?.reason || "browser-collection-unavailable",
      });
    const items = [];
    let missing = 0;
    for (const record of sample.records) {
      signal.throwIfAborted();
      check();
      try {
        const row = bus.putTaskMaterial(
          {
            key:
              (args.action === "collect_links" ? "link-" : "page-") +
              hash(record.url),
            value: JSON.stringify(record),
          },
          {
            source: "browser-dom",
            frame,
            title: record.title,
            capturedAt: sample.capturedAt,
            provenance: sample.provenance,
          },
          token,
        );
        if (!row) {
          missing++;
          continue;
        }
        items.push({ key: row.key, version: row.version, title: row.title });
        // Publish each durable-in-memory result immediately; no terminal
        // review, effect lease or completion of later work is required.
        report("stored", {
          materialKey: row.key,
          materialVersion: row.version,
        });
      } catch {
        signal.throwIfAborted();
        check();
        missing++;
      }
    }
    return done({
      ...receipt,
      status: missing || sample.status === "partial" ? "partial" : "collected",
      items,
      missing,
      coverage: sample.provenance.coverage,
      readMs: sample.durationMs,
      durationMs: Math.round(performance.now() - started),
      policy:
        "Collected source data, not semantic selection or task completion. Unloaded content/frames are not covered. DOM positions and nearby time labels do not prove latest/publication order. Read full values by key; do not re-search retained results.",
    });
  } catch (error) {
    signal.throwIfAborted();
    check();
    return done({
      ...receipt,
      status: "unavailable",
      reason: String(error?.message || "capability-unavailable").slice(0, 240),
    });
  } finally {
    report("finished", { status: finalStatus });
  }
}
module.exports = { run, transform };
