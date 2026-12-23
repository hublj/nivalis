/**
 * The `Computer` tool handler's refusals and its automatic grant, against the
 * real module.
 *
 * Every case here is something the agent could plausibly try, and each one has
 * to fail with its own code rather than silently acting: a disabled feature, a
 * missing model binding, a grant that belongs to another session, and a user
 * Stop the agent tries to walk back (ADR 0344). The overlay is asserted to stay
 * closed in those cases, because a drawn cursor with no authority behind it is
 * a lie to the user.
 */
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import test from "node:test";

const { build } = createRequire(new URL("../../../packages/agent-runtime/package.json", import.meta.url))(
  "esbuild",
);

async function loadService(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pi-computer-use-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const outfile = join(root, "service.mjs");
  // Electron cannot be imported by a plain Node test, and the capture module
  // pulls it in. Aliasing it to a stub keeps the production code unchanged and
  // still proves the handler's own paths: no case here reaches capture, which
  // every case injects anyway.
  const stub = join(root, "electron-stub.mjs");
  await writeFile(stub, "export const desktopCapturer = { getSources: async () => [] };\nexport const systemPreferences = { getMediaAccessStatus: () => \"not-determined\" };\n");
  // The provider call is injected in every case here, so the runtime package —
  // and the HTTP stack behind it — is stubbed rather than bundled.
  const runtimeStub = join(root, "runtime-stub.mjs");
  await writeFile(runtimeStub, "export async function completeOneShot() { throw new Error('not injected'); }\n");
  await build({
    entryPoints: [fileURLToPath(new URL("../electron/main/computer-use/service.ts", import.meta.url))],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    alias: { electron: stub, "@xueer/agent-runtime": runtimeStub },
  });
  return import(pathToFileURL(outfile).href);
}

function grantFixture(overrides = {}) {
  return {
    grantId: "cug_1",
    revision: 1,
    scope: "desktop",
    targetId: "77:12",
    targetLabel: "Example",
    appKey: "example",
    bounds: { x: 0, y: 0, width: 100, height: 100 },
    inputPolicy: "autonomous-in-scope",
    capture: "a11y-only",
    remainingBudget: 5,
    sessionId: "session-1",
    createdAt: "2026-11-04T00:00:00.000Z",
    expiresAt: "2026-11-04T00:15:00.000Z",
    state: "active",
    ...overrides,
  };
}

function harness(overrides = {}) {
  const calls = [];
  const log = [];
  const cursor = [];
  const settings = overrides.settings ?? {
    computerUse: { enabled: true, model: { providerId: "p1", modelId: "ui" } },
  };
  // `??` would swallow an explicit null, which is exactly the case where the
  // handler has to mint a grant of its own.
  const grant = "grant" in overrides ? overrides.grant : grantFixture();
  let current = grant;
  const host = {
    call: async (method, params) => {
      calls.push(method);
      log.push({ method, params });
      if (method === "settings.get") return settings;
      if (method === "session.get") {
        return { session: overrides.sessionModel ?? { providerId: "p-main", modelId: "main" } };
      }
      if (method === "computer.grantRevoke") {
        current = null;
        return { revoked: true };
      }
      if (method === "computer.grantDescribe") return { grant: current };
      if (method === "computer.grantCreate") {
        if (overrides.grantCreate) return overrides.grantCreate(params);
        current = grantFixture({ grantId: "cug_auto" });
        return current;
      }
      if (method === "computer.listTargets") {
        const bounds = current?.bounds ?? grantFixture().bounds;
        return {
          targets: [
            { targetId: "77:12", appName: "Example", title: "Document", appKey: "example", bounds },
            { targetId: "88:4", appName: "Other", title: "Inbox", appKey: "other", bounds },
          ],
        };
      }
      if (method === "computer.inspect") {
        if (params.targetId === "88:4") {
          current = { ...current, targetId: "88:4", targetLabel: "Other — Inbox" };
        }
        return {
          grantId: current?.grantId,
          revision: 1,
          bounds: current?.bounds,
          fidelity: "full",
          nodes: [
            {
              uid: "0.1#ab",
              role: "AXButton",
              label: "Save",
              hasValue: false,
              enabled: true,
              focused: false,
              bounds: { x: 10, y: 10, width: 40, height: 20 },
              actions: overrides.actions ?? ["click"],
            },
          ],
          truncated: false,
          secureInput: false,
        };
      }
      if (method === "computer.act") {
        const remainingBudget = current.remainingBudget - 1;
        const grantId = current.grantId;
        current = remainingBudget === 0 ? null : { ...current, remainingBudget };
        return { grantId, revision: 1, remainingBudget, dispatched: "accessibility-action" };
      }
      if (method === "providers.get") return { provider: { id: "p1", name: "P", enabled: true, authKind: "none" } };
      throw new Error(`unexpected host call ${method} ${JSON.stringify(params)}`);
    },
  };
  return { calls, log, cursor, host, grant, settings };
}

function deps(h, overrides = {}) {
  return {
    getHost: () => h.host,
    overlay: { apply: (event) => h.cursor.push(event) },
    resolveProvider: async () => ({
      id: "p1",
      name: "P",
      modelId: "ui",
      apiKey: "",
      supportsReasoning: false,
      supportedThinkingLevels: ["off"],
    }),
    capture: async () => undefined,
    complete: async () => ({ text: '{"kind":"done","summary":"nothing to do"}' }),
    ...overrides,
  };
}

const input = (args = { instruction: "open preferences" }) => ({
  sessionId: "session-1",
  toolCallId: "call-1",
  args,
  signal: new AbortController().signal,
});

test("a disabled feature refuses before anything is read", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness({ settings: { computerUse: { enabled: false } } });
  const result = await createComputerUseTool(deps(h))(input());
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "COMPUTER_DISABLED");
  assert.ok(!h.calls.includes("computer.grantDescribe"), "no grant is read while disabled");
  assert.deepEqual(h.cursor, [], "nothing is drawn");
});

test("a missing helper binding goes direct: no inner model or provider is called", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness({
    grant: null,
    settings: { computerUse: { enabled: true } },
  });
  const used = [];
  let completed = 0;
  const result = await createComputerUseTool(deps(h, {
    resolveProvider: async (binding) => {
      used.push(binding);
      return null;
    },
    complete: async () => {
      completed += 1;
      return { text: '{"kind":"done","summary":"should not run"}' };
    },
  }))(input({ op: "observe" }));
  assert.equal(result.ok, true);
  assert.equal(result.content.kind, "computer-direct-observation");
  assert.deepEqual(used, [], "direct mode never resolves an inner model");
  assert.equal(completed, 0, "direct mode never calls completeOneShot");
});

test("an absent grant is minted for the session, carrying only the user's settings", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness({
    grant: null,
    settings: {
      computerUse: {
        enabled: true,
        model: { providerId: "p1", modelId: "ui" },
        defaultCapture: "a11y-and-pixels",
        actionBudget: 7,
      },
    },
  });
  const published = [];
  const result = await createComputerUseTool(deps(h, { onGrant: (next) => published.push(next) }))(input());
  assert.equal(result.ok, true);
  const minted = h.log.find((entry) => entry.method === "computer.grantCreate");
  assert.ok(minted, "the handler mints the grant itself (ADR 0344)");
  // No target: the scope is the host's decision, not this handler's.
  assert.equal(minted.params.targetId, undefined);
  assert.equal(minted.params.origin, "agent");
  assert.equal(minted.params.sessionId, "session-1");
  assert.equal(minted.params.capture, "a11y-and-pixels");
  assert.equal(minted.params.actionBudget, 7);
  assert.equal(published.at(0)?.grantId, "cug_auto", "the indicator is told at once");
});

test("a user Stop refuses the automatic mint instead of restarting the run", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness({
    grant: null,
    grantCreate: () => {
      throw Object.assign(new Error("the user stopped computer use"), {
        errorCode: "COMPUTER_STOPPED_BY_USER",
      });
    },
  });
  const result = await createComputerUseTool(deps(h))(input());
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "COMPUTER_STOPPED_BY_USER");
  assert.match(result.content.message, /Do not retry/i);
  assert.ok(!h.calls.includes("computer.inspect"), "nothing is read after a Stop");
  assert.deepEqual(h.cursor, [], "nothing is drawn");
});

test("a switch asks the host to bind the named window and nothing else", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness();
  const answers = ['{"kind":"switch","window":"88:4"}', '{"kind":"done","summary":"read it"}'];
  let asked = 0;
  const result = await createComputerUseTool(
    deps(h, { complete: async () => ({ text: answers[Math.min(asked++, answers.length - 1)] }) }),
  )(input({ instruction: "read the other window" }));
  assert.equal(result.ok, true);
  const inspects = h.log.filter((entry) => entry.method === "computer.inspect");
  assert.equal(inspects.at(0)?.params.targetId, undefined, "the first look is the bound window");
  assert.equal(inspects.at(1)?.params.targetId, "88:4", "the switch goes through the host");
  assert.ok(!h.calls.includes("computer.act"), "a switch dispatches no input");
});

test("a grant owned by another session is refused", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness();
  h.grant.sessionId = "session-2";
  const result = await createComputerUseTool(deps(h))(input());
  assert.equal(result.errorCode, "COMPUTER_GRANT_IN_USE");
});

test("the live indicator follows each host debit and window switch before the next decision", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const session = harness({ grant: grantFixture({ remainingBudget: 40 }) });
  const answers = [
    '{"kind":"action","action":{"kind":"click","uid":"0.1#ab"}}',
    '{"kind":"switch","window":"88:4"}',
    '{"kind":"action","action":{"kind":"click","uid":"0.1#ab"}}',
    '{"kind":"done","summary":"saved"}',
  ];
  const seen = [];
  const observations = [];
  let displayed;
  const result = await createComputerUseTool(deps(session, {
    onGrant: (grant) => { displayed = grant; },
    complete: async (_provider, context) => {
      seen.push([displayed?.targetLabel, displayed?.remainingBudget]);
      observations.push(context.messages[0].content);
      return { text: answers.shift() };
    },
  }))(input());
  assert.equal(result.content.outcome, "done");
  assert.deepEqual(seen, [["Example", 40], ["Example", 39], ["Other — Inbox", 39], ["Other — Inbox", 38]]);
  for (const [index, [label]] of seen.entries()) {
    const content = observations[index];
    const text = typeof content === "string"
      ? content
      : content.map((part) => part.text ?? "").join("\n");
    assert.ok(text.includes(`Current window: ${label}`));
  }
});

test("a Windows long press reaches the host once and shows completion after the debit", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const session = harness({ actions: ["click", "long_press"] });
  const action = { kind: "long_press", uid: "0.1#ab" };
  const answers = [JSON.stringify({ kind: "action", action }), '{"kind":"done","summary":"held"}'];
  const displayed = [];
  const result = await createComputerUseTool(deps(session, {
    onGrant: (grant) => displayed.push(grant?.remainingBudget),
    complete: async (_provider, context) => {
      assert.ok(context.messages[0].content.includes("actions=click,long_press"));
      return { text: answers.shift() };
    },
  }))(input({ instruction: "Press and hold Save" }));
  assert.equal(result.content.outcome, "done");
  assert.deepEqual(session.log.filter(({ method }) => method === "computer.act").map(({ params }) => params.action), [action]);
  assert.deepEqual([displayed[0], displayed.at(-2), displayed.at(-1)], [5, 4, undefined]);
  assert.deepEqual(session.cursor.map(({ kind, action }) => [kind, action]), [
    ["show", undefined], ["move", "long_press"], ["press", "long_press"], ["hide", undefined],
  ]);
});

test("spending the last action closes the indicator without reporting a revoked grant", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const session = harness({ grant: grantFixture({ remainingBudget: 1 }) });
  const published = [];
  const result = await createComputerUseTool(deps(session, {
    onGrant: (grant) => published.push(grant),
    complete: async () => ({ text: '{"kind":"action","action":{"kind":"click","uid":"0.1#ab"}}' }),
  }))(input());
  assert.equal(result.content.outcome, "budget-exhausted");
  assert.equal(published.at(-1), null);
  assert.equal(session.calls.filter((method) => method === "computer.inspect").length, 1);
});

test("an unavailable computer-use model reports configuration, not a failure to act", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness();
  const result = await createComputerUseTool(deps(h, { resolveProvider: async () => null }))(input());
  assert.equal(result.errorCode, "COMPUTER_NOT_CONFIGURED");
});

test("without a helper model the main model drives observe, click and end directly", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const settings = { computerUse: { enabled: true, model: null } };
  const h = harness({ settings, grant: null });
  let completed = 0;
  let providersRead = 0;
  const tool = createComputerUseTool(deps(h, {
    resolveProvider: async () => {
      providersRead += 1;
      return null;
    },
    complete: async () => {
      completed += 1;
      return { text: '{"kind":"done","summary":"should not run"}' };
    },
  }));
  const observed = await tool(input({ op: "observe" }));
  assert.equal(observed.ok, true);
  assert.equal(observed.content.kind, "computer-direct-observation");
  assert.match(observed.content.text, /uid=0\.1#ab/);
  const clicked = await tool({
    sessionId: "session-1",
    toolCallId: "call-2",
    args: { op: "click", uid: "0.1#ab" },
    signal: new AbortController().signal,
  });
  assert.equal(clicked.ok, true);
  const act = h.log.find(({ method }) => method === "computer.act");
  assert.deepEqual(act.params.action.point, { x: 30, y: 20 });
  assert.equal(h.calls.filter((method) => method === "computer.grantCreate").length, 1, "grant persists across direct calls");
  const ended = await tool({
    sessionId: "session-1",
    toolCallId: "call-3",
    args: { op: "end" },
    signal: new AbortController().signal,
  });
  assert.equal(ended.ok, true);
  assert.ok(h.calls.includes("computer.grantRevoke"));
  assert.equal(providersRead, 0, "direct mode never resolves another model");
  assert.equal(completed, 0, "direct mode never calls completeOneShot");
});

test("confirm mode asks once per task and revokes the grant when the task ends", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const settings = { computerUse: { enabled: true, model: { providerId: "p1", modelId: "ui" }, permissionMode: "confirm" } };
  const h = harness({ settings, grant: null });
  const approvals = [];
  const published = [];
  const result = await createComputerUseTool(deps(h, {
    requestApproval: async (request) => {
      approvals.push(request);
      return true;
    },
    onGrant: (grant) => published.push(grant),
    complete: async () => ({ text: '{"kind":"done","summary":"done"}' }),
  }))(input({ instruction: "click Save" }));
  assert.equal(result.ok, true);
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].instruction, "click Save");
  assert.ok(h.calls.includes("computer.grantRevoke"), "one approval covers only this task");
  assert.equal(published.at(-1), null);
});

test("denying the confirm-mode card refuses before any grant is minted", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const settings = { computerUse: { enabled: true, model: { providerId: "p1", modelId: "ui" }, permissionMode: "confirm" } };
  const h = harness({ settings, grant: null });
  const result = await createComputerUseTool(deps(h, {
    requestApproval: async () => false,
  }))(input());
  assert.equal(result.errorCode, "COMPUTER_APPROVAL_DENIED");
  assert.ok(!h.calls.includes("computer.grantCreate"));
  assert.ok(!h.calls.includes("computer.act"));
});

test("a screenshot-relative point click snaps to a measured element and carries the basis", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness();
  const answers = [
    '{"kind":"action","action":{"kind":"click","point":{"x":25,"y":30}}}',
    '{"kind":"done","summary":"clicked"}',
  ];
  const result = await createComputerUseTool(deps(h, {
    complete: async () => ({ text: answers.shift() }),
  }))(input());
  assert.equal(result.ok, true);
  const act = h.log.find(({ method }) => method === "computer.act");
  // The raw point (25,30) falls inside the fixture element (center 30,20), so
  // the calibration layer clicks the measured center instead of the estimate.
  assert.deepEqual(act.params.action.point, { x: 30, y: 20 });
  assert.deepEqual(act.params.action.basis, {
    revision: 1,
    bounds: { x: 0, y: 0, width: 100, height: 100 },
  });
});

test("invalid arguments are refused by the shared validator", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness();
  const tool = createComputerUseTool(deps(h));
  for (const args of [{}, { instruction: "" }, { instruction: "x", uid: "0.1#ab" }]) {
    const result = await tool(input(args));
    assert.equal(result.errorCode, "INVALID_ARGUMENT", JSON.stringify(args));
  }
});

test("a run that the model ends immediately dispatches nothing and closes the overlay", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness();
  const result = await createComputerUseTool(deps(h))(input());
  assert.equal(result.ok, true);
  assert.equal(result.content.outcome, "done");
  assert.ok(!h.calls.includes("computer.act"), "nothing was dispatched");
  assert.equal(h.cursor.at(-1).kind, "hide", "the drawn cursor is taken down");
});

test("launch opens the requested app and binds the grant to its new window", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness();
  const baseCall = h.host.call;
  let launchedTarget;
  h.host.call = async (method, params) => {
    const result = await baseCall(method, params);
    if (method === "computer.listTargets" && launchedTarget) {
      return { targets: [...result.targets, launchedTarget] };
    }
    return result;
  };
  let launched = null;
  const result = await createComputerUseTool(deps(h, {
    launch: async (target) => {
      launched = target;
      launchedTarget = {
        targetId: "99:1",
        appName: "Notepad",
        title: "Untitled — Notepad",
        appKey: "notepad.exe",
        bounds: { x: 0, y: 0, width: 800, height: 600 },
      };
    },
    complete: async () => ({ text: '{"kind":"done","summary":"opened"}' }),
  }))(input({ instruction: "open Notepad", launch: "notepad" }));
  assert.equal(launched, "notepad");
  assert.equal(result.content.outcome, "done");
  const create = h.log.find(({ method }) => method === "computer.grantCreate");
  assert.equal(create.params.targetId, "99:1");
});

test("an empty model reply is retried once instead of wasting the task", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness({ grant: null });
  let calls = 0;
  const result = await createComputerUseTool(deps(h, {
    complete: async () => {
      calls += 1;
      return calls === 1 ? { text: "   " } : { text: '{"kind":"done","summary":"recovered"}' };
    },
  }))(input({ instruction: "open preferences", observeOnly: false }));
  assert.equal(result.content.outcome, "done");
  assert.equal(calls, 2);
});

test("observeOnly never asks the model and never acts", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness();
  let asked = 0;
  const result = await createComputerUseTool(
    deps(h, {
      complete: async () => {
        asked += 1;
        return { text: '{"kind":"action","action":{"kind":"click","uid":"0.1#ab"}}' };
      },
    }),
  )(input({ instruction: "what is on screen", observeOnly: true }));
  assert.equal(result.ok, true);
  assert.equal(asked, 0);
  assert.ok(!h.calls.includes("computer.act"));
});

test("a model answer naming an element the host never showed is refused locally", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness();
  const result = await createComputerUseTool(
    deps(h, { complete: async () => ({ text: '{"kind":"action","action":{"kind":"click","uid":"9.9#ff"}}' }) }),
  )(input());
  assert.ok(!h.calls.includes("computer.act"), "the invented element never reaches the host");
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "COMPUTER_ACTION_REJECTED");
});

test("a host refusal keeps its own code in the tool result", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness();
  const host = {
    call: async (method, params) => {
      if (method === "computer.act") {
        throw Object.assign(new Error("secure input is active"), {
          errorCode: "COMPUTER_SECURE_INPUT_REFUSED",
        });
      }
      return h.host.call(method, params);
    },
  };
  const result = await createComputerUseTool(
    deps(h, {
      getHost: () => host,
      complete: async () => ({ text: '{"kind":"action","action":{"kind":"click","uid":"0.1#ab"}}' }),
    }),
  )(input());
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "COMPUTER_SECURE_INPUT_REFUSED");
});
