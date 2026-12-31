const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parse, planBatch } = require("../app/pilot/dsl");
const {
  capabilities,
  precondition,
  barrier,
  repeatKind,
  navigationSteps,
  independentNavigation,
  browserNavigationInput,
  browserNavigationPrecondition,
} = require("../app/pilot/action-semantics");

test("URL navigation requires a native browser, not an unrelated foreground or a name substring", () => {
  const steps = parse(
    'press esc\nhotkey cmd+t\npaste "https://example.test/"\npress enter',
  );
  assert.equal(browserNavigationInput(steps), true);
  for (const app of [
    "WeChat",
    "微信",
    "Terminal",
    "Safari Notes",
    "Ledger Live",
    "",
    null,
  ])
    assert.equal(
      browserNavigationPrecondition(steps, { app }).code,
      "browser-target-unverified",
      String(app),
    );
  for (const app of ["Safari", "Google Chrome", "Microsoft Edge"])
    assert.equal(browserNavigationPrecondition(steps, { app }), null);
  for (const commands of [
    'paste "https://example.test/"\npress enter',
    "hotkey cmd+t",
    'hotkey cmd+t\ntype "terminal work"',
    'open_url "https://example.test/"',
  ])
    assert.equal(
      browserNavigationPrecondition(parse(commands), { app: "WeChat" }),
      null,
      commands,
    );
});

test("capabilities recognize browsers and leave unknown apps permissive", () => {
  assert.equal(capabilities("Safari").browser, true);
  assert.equal(capabilities("Google Chrome").browser, true);
  assert.equal(capabilities("WeChat").browser, false);
  assert.deepEqual(capabilities("").browser, null);
  assert.deepEqual(capabilities("SomeNewApp").browser, false);
});

test("browser-only shortcuts are rejected in a known non-browser app", () => {
  const [address] = parse("hotkey cmd+l");
  const blocked = precondition(address, { app: "WeChat" });
  assert.equal(blocked.code, "browser-only");
  assert.match(blocked.reason, /WeChat/);
  assert.equal(precondition(address, { app: "Safari" }), null);
  assert.equal(precondition(address, { app: "" }), null);
  const [back] = parse("hotkey cmd+w");
  assert.equal(precondition(back, { app: "WeChat" }), null);
});

test("a batch is split when later commands depend on an unobserved screen", () => {
  const cut = barrier(parse("click 466,397\nhotkey cmd+l\nhotkey cmd+c"));
  assert.deepEqual(cut, { index: 1, reason: "navigation" });
  assert.deepEqual(barrier(parse("click 466,397\nswitch 微信")), {
    index: 1,
    reason: "app-switch",
  });
  assert.deepEqual(barrier(parse("switch 微信\nclick 10,20")), {
    index: 1,
    reason: "app-switch",
  });
  assert.deepEqual(barrier(parse("press space\npress space")), {
    index: 1,
    reason: "toggle",
  });
  assert.deepEqual(barrier(parse("press enter\nhotkey cmd+l")), {
    index: 1,
    reason: "navigation",
  });
});

test("form fill and direct scroll-close sequences stay in one batch", () => {
  assert.equal(barrier(parse("click 12,34\npress enter")), null);
  assert.equal(barrier(parse('click 12,34\ntype "hello"\npress enter')), null);
  assert.equal(
    barrier(parse('hotkey cmd+l\ntype "https://a.test"\npress enter')),
    null,
  );
  assert.equal(
    barrier(parse('hotkey cmd+t\ntype "a.test"\npress enter')),
    null,
  );
  assert.equal(barrier(parse("scroll -500\nhotkey cmd+l")), null);
  assert.equal(barrier(parse("move 10,20\nobserve 100")), null);
});

test("scrolling waits for a fresh frame before reading further or acting", () => {
  assert.deepEqual(barrier(parse("scroll -400\nscroll -400")), {
    index: 1,
    reason: "scroll",
  });
  assert.deepEqual(barrier(parse("scroll 400\nclick 50,60")), {
    index: 1,
    reason: "scroll",
  });
  assert.deepEqual(barrier(parse("click 10,20\nscroll 400")), {
    index: 1,
    reason: "scroll",
  });
  assert.equal(barrier(parse("scroll 400\nobserve 300")), null);
  assert.equal(barrier(parse("scroll 10,20 400")), null);
});

test("planBatch cuts the batch before navigation and reports the barrier", () => {
  const plan = planBatch(
    "click 466,397\nhotkey cmd+l\nhotkey cmd+c\nswitch 微信",
    "darwin",
  );
  assert.deepEqual(plan.steps, [{ action: "click", x: 466, y: 397 }]);
  assert.equal(plan.commands, "click 466,397");
  assert.equal(plan.discarded, "hotkey cmd+l\nhotkey cmd+c\nswitch 微信");
  assert.equal(plan.barrier, "navigation");
  const intact = planBatch("click 12,34\npress enter", "darwin");
  assert.equal(intact.steps.length, 2);
  assert.equal(intact.commands, undefined);
});

test("structural shortcut kinds are derived from the action, not wording", () => {
  assert.equal(repeatKind(parse("hotkey cmd+w")[0]), "close");
  assert.equal(repeatKind(parse("hotkey cmd+r")[0]), "reload");
  assert.equal(repeatKind(parse("hotkey cmd+t")[0]), "newTab");
  assert.equal(repeatKind(parse("hotkey cmd+q")[0]), "quit");
  assert.equal(repeatKind(parse("click 10,20")[0]), "");
});

test("one navigation key ends the batch before speculative activation, typing or more Tabs", () => {
  for (const key of ["tab", "shift+tab", "ctrl+tab", "cmd+tab", "alt+tab"]) {
    for (const tail of [
      "press enter",
      "press space",
      "press tab",
      'type "draft"',
      "click 10,20",
    ]) {
      const plan = planBatch(`press ${key}\n${tail}`, "darwin");
      assert.equal(plan.steps.length, 1, `${key}: ${tail}`);
      assert.equal(plan.barrier, "keyboard-navigation");
      assert.equal(plan.discarded, tail);
    }
  }
  assert.equal(planBatch("press tab\ninspect", "darwin").steps.length, 2);
  assert.throws(() => planBatch('press tab\ndone "sent"', "darwin"));
  // Verified blank-browser anchor is still a single atomic preparation batch.
  assert.equal(
    planBatch("focusclick 100,200\npress tab\ninspect", "darwin", true).steps
      .length,
    3,
  );
});

test("held navigation modifiers keep releases but cannot bypass the observation boundary", () => {
  const keys = "keydown cmd\npress tab\nkeyup cmd";
  const plan = planBatch(keys + '\ntype "private text"', "darwin");
  assert.equal(plan.steps.length, 3);
  assert.equal(plan.commands, keys);
  assert.equal(plan.discarded, 'type "private text"');
  assert.equal(navigationSteps(plan.steps)[0].kind, "app");
  assert.throws(
    () =>
      planBatch("keydown shift\npress tab\npress enter\nkeyup shift", "darwin"),
    /Release held inputs/,
  );
  assert.equal(navigationSteps(parse("press ctrl+tab"))[0].kind, "group");
  assert.equal(navigationSteps(parse("press shift+tab"))[0].kind, "control");
});

test("only a fresh-browser new-tab HTTP navigation is independent of old input", () => {
  for (const [platform, key] of [
    ["darwin", "cmd+t"],
    ["win32", "ctrl+t"],
    ["linux", "ctrl+t"],
  ]) {
    for (const verb of ["type", "paste"]) {
      assert(
        independentNavigation(
          parse(
            `${key.startsWith("cmd") ? "hotkey" : "press"} ${key}\n${verb} "https://example.test/search?q=GPU"\npress enter\ninspect`,
          ),
          { app: "Google Chrome", platform },
        ),
      );
    }
  }
  const candidate = parse(
    'hotkey cmd+t\npaste "https://example.test"\npress enter',
  );
  for (const app of [null, "", "WeChat"])
    assert.equal(
      independentNavigation(candidate, { app, platform: "darwin" }),
      false,
    );
  for (const platform of [undefined, "win32", "linux", "unknown"])
    assert.equal(
      independentNavigation(candidate, { app: "Safari", platform }),
      false,
    );
  for (const commands of [
    "press enter",
    'paste "https://example.test"\npress enter',
    'hotkey cmd+l\npaste "https://example.test"\npress enter',
    'hotkey cmd+t\npaste "GPU news"\npress enter',
    'hotkey cmd+t\npaste "javascript:alert(1)"\npress enter',
    'hotkey cmd+t\npaste "file:///tmp/test"\npress enter',
    'hotkey cmd+t\npaste "https://user:password@example.test"\npress enter',
    'hotkey cmd+t\npaste "https://example.test has spaces"\npress enter',
    'hotkey cmd+t\npaste "https://example.test"\npress tab',
    'hotkey cmd+t\npaste "https://example.test"\npress enter\npress enter',
    'hotkey cmd+t\npaste "https://example.test"\npress enter\nclick 50,50',
  ])
    assert.equal(
      independentNavigation(parse(commands), {
        app: "Safari",
        platform: "darwin",
      }),
      false,
      commands,
    );
  candidate[1].deletion = true;
  assert.equal(
    independentNavigation(candidate, { app: "Safari", platform: "darwin" }),
    false,
  );
});

test("independent navigation requires an exact native browser name, not a substring", () => {
  const steps = parse(
    'hotkey cmd+t\npaste "https://example.test/search"\npress enter',
  );
  for (const app of [
    "Ledger Live",
    "Search",
    "Opera Editor",
    "Safari Notes",
    "Microsoft Edge WebView2",
  ])
    assert.equal(
      independentNavigation(steps, { app, platform: "darwin" }),
      false,
      app,
    );
  for (const app of [
    "Safari.app",
    "Google Chrome",
    "Google Chrome Canary",
    "Microsoft Edge",
    "Firefox",
    "谷歌浏览器",
  ])
    assert.equal(
      independentNavigation(steps, { app, platform: "darwin" }),
      true,
      app,
    );
});

test("independent navigation admits bounded passive tails, never dependent input", () => {
  const prefix = 'hotkey cmd+t\npaste "https://example.test/"\npress enter';
  for (const tail of [
    "wait 1200\ninspect",
    "sleep 1200\ninspect",
    "observe 500",
    "wait 0\ninspect",
  ])
    assert.equal(
      independentNavigation(parse(`${prefix}\n${tail}`), {
        app: "Safari",
        platform: "darwin",
      }),
      true,
      tail,
    );
  for (const tail of [
    "wait 1200\npress enter",
    'sleep 1200\npaste "draft"',
    "sleep 500\nclick 20,30",
  ])
    assert.equal(
      independentNavigation(parse(`${prefix}\n${tail}`), {
        app: "Safari",
        platform: "darwin",
      }),
      false,
      tail,
    );
  for (const ms of [-1, NaN, Infinity, 5001])
    assert.equal(
      independentNavigation([...parse(prefix), { action: "sleep", ms }], {
        app: "Safari",
        platform: "darwin",
      }),
      false,
    );
});
