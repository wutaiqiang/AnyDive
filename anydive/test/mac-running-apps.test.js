const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

test("native inventory lists only running regular apps and decodes NSString names via UTF8String", () => {
  const rows = [
    {
      pid: 71,
      name: "Google Chrome",
      policy: 0,
      path: "/Applications/Google Chrome.app",
    },
    {
      pid: 72,
      name: "Chrome Helper",
      policy: 1,
      path: "/Applications/Helper.app",
    },
    { pid: 73, name: "京 ME", policy: 0, path: "/Applications/JingME.app" },
    { pid: 42, name: "AnyDive", policy: 0, path: "/Applications/AnyDive.app" },
  ];
  const send = (receiver, selector, index) => {
    switch (selector) {
      case "sharedWorkspace":
        return "workspace";
      case "runningApplications":
        return rows;
      case "count":
        return receiver.length;
      case "objectAtIndex:":
        return receiver[index];
      case "activationPolicy":
        return receiver.policy;
      case "processIdentifier":
        return receiver.pid;
      case "bundleURL":
        return { path: receiver.path };
      case "fileSystemRepresentation":
        return receiver.path;
      case "localizedName":
        return { string: receiver.name };
      case "UTF8String":
        return receiver.string;
      default:
        assert.fail(`unexpected side effect or selector ${selector}`);
    }
  };
  const source = fs.readFileSync(require.resolve("../app/native"), "utf8");
  const apps = vm.runInNewContext(
    source.slice(
      source.indexOf("function macApps()"),
      source.indexOf("function quartz()"),
    ) + "\nmacApps()",
    {
      process: { pid: 42 },
      ffi: {
        load: () => ({
          func: (signature) =>
            /objc_getClass|sel_registerName/.test(signature)
              ? (name) => name
              : send,
        }),
      },
    },
  );
  assert.deepEqual(JSON.parse(JSON.stringify(apps.runningApplications())), [
    {
      pid: 71,
      name: "Google Chrome",
      bundlePath: "/Applications/Google Chrome.app",
    },
    { pid: 73, name: "京 ME", bundlePath: "/Applications/JingME.app" },
  ]);
});
