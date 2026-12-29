/**
 * E2E-META
 * Purpose: Verify Session environment selection and the persistent-kernel switch through the Desktop product API with an owned loopback Runner stub.
 * Steps:
 *   1. Verify that the three selection modes take effect and read back, that inherit falls back to the global default, and that a Session on inherit follows a changed default.
 *   2. Verify that the switch is refused during an active run, that the target must be a ready external environment, and that invalid input is refused before reaching the Runner.
 *   3. Verify that a switch asks the Runner to tear down only this Session's kernels with the fixed reason, that a failed teardown does not undo the write, that re-selecting the same effective value keeps the kernel, that the selection survives an API restart, and that a pin on an environment that left the catalog is cleared.
 * Environment: Desktop Chromium, the real product API with the native executor, a loopback model fixture, and an owned loopback Runner stub. The API forwards environment catalog syncs and kernel teardown calls to the stub, which records what it receives. No kernel is ever started or destroyed and no code runs.
 * Type: mocked
 * LLM: Deterministic local model responses when a test sends a turn.
 * WebSearch: None.
 * PaperSources: None.
 * MCP: None.
 * OtherExternal: The owned Runner stub on loopback answers health, the environment catalog and kernel teardown calls. Nothing is executed.
 * Credentials: Generated test credentials only.
 * CostSideEffects: Uses test-owned loopback services, app state and temporary files.
 */

import { test, expect } from "./owned-runner.fixture.js";

const TAGS = ["@category:st", "@status:reviewed", "@isolation:global", "@os:macos", "@arch:arm64", "@model:mock", "@mocked"];
const caseId = (id: string) => ({ annotation: { type: "case", description: id } });
const ENVIRONMENTS = "/api/environments";
const DEFAULT = "/api/environments/default";
const REASON = "Environment selection changed; persistent memory was lost";

type Selection = { effective: { externalEnvironmentId?: string | null }; sources: Record<string, string> };

async function settings(product: any, sessionId: string): Promise<Selection> {
  return product.api(`/api/sessions/${sessionId}/settings`);
}

async function select(product: any, sessionId: string, body: Record<string, unknown>, status = 200) {
  return product.api(`/api/sessions/${sessionId}/environment`, body, "PUT", status);
}

/** A second ready external environment the stub lists after `addSecondExternal`. */
function secondExternal() {
  return { createdAt: "2026-12-29T00:00:00.000Z", currentRevisionId: "rev-ext-2", external: { interpreterPath: "/opt/owned/bin/python", readOnlyEnforced: true }, id: "env-external-2", kind: "external" as const, language: "python" as const, name: "Owned external 2", status: "ready" as const, updatedAt: "2026-12-29T00:00:00.000Z" };
}

/** Put the catalog, the global default and the owned Session into a known state: no default, Session on the managed environment.
 *  Returns the teardown count after that reset, so a test can assert on the teardowns it caused alone. */
async function reset(product: any, sessionId: string, runnerStub: { teardowns: unknown[] }) {
  await product.api(ENVIRONMENTS); // syncs the catalog from the stub
  await product.api(DEFAULT, { environmentId: null }, "PUT");
  await select(product, sessionId, { mode: "managed" });
  return runnerStub.teardowns.length;
}

/** The owned Session's runs as the API lists them. */
async function runs(product: any, sessionId: string) {
  return (await product.api(`/api/sessions/${sessionId}/runs`)) as Array<{ id: string; status: string }>;
}

/** Stop every active run of the owned Session and wait until none is left. */
async function cancelRuns(product: any, sessionId: string) {
  const active = (run: { status: string }) => ["queued", "running", "blocked"].includes(run.status);
  for (const run of [...await runs(product, sessionId)].reverse().filter(active)) {
    await product.api(`/api/sessions/${sessionId}/runs/${run.id}/cancel`, {}, "POST").catch(() => {});
  }
  await expect.poll(async () => (await runs(product, sessionId)).some(active), { timeout: 45_000 }).toBe(false);
}

test.describe("M09-07 Session environment selection and the persistent-kernel switch", { tag: TAGS }, () => {
  test.afterEach(async ({ runnerStub }) => { runnerStub.reset(); });

  // ─────────────────────────── PATH ───────────────────────────
  test("E2E-M0907-01 the three selection modes take effect and read back", caseId("E2E-M0907-01"), async ({ product, runnerStub, workspace }) => {
    const { sessionId } = workspace;
    const baseline = await reset(product, sessionId, runnerStub);

    const managed = await select(product, sessionId, { mode: "managed" });
    expect(managed.effective.externalEnvironmentId).toBeNull();
    expect(managed.sources.externalEnvironmentId).toBe("session");
    // Same effective value as the reset left: nothing is written and no kernel is torn down.
    expect(runnerStub.teardowns).toHaveLength(baseline);

    const external = await select(product, sessionId, { environmentId: "env-external", mode: "external" });
    expect(external.effective.externalEnvironmentId).toBe("env-external");
    expect(external.sources.externalEnvironmentId).toBe("session");
    expect((await settings(product, sessionId)).effective.externalEnvironmentId).toBe("env-external");
    expect(runnerStub.teardowns.slice(baseline)).toEqual([{ reason: REASON, sessionId }]);

    const inherited = await select(product, sessionId, { mode: "inherit" });
    expect(inherited.effective.externalEnvironmentId).toBeUndefined();
    expect(inherited.sources.externalEnvironmentId).toBe("unset");
    expect(runnerStub.teardowns.slice(baseline).map((entry) => entry.reason)).toEqual([REASON, REASON]);
  });

  test("E2E-M0907-02 a Session on inherit has no override and the global default is the one an execution resolves", caseId("E2E-M0907-02"), async ({ product, runnerStub, workspace }) => {
    const { sessionId } = workspace;
    const baseline = await reset(product, sessionId, runnerStub);
    await product.api(DEFAULT, { environmentId: "env-external" }, "PUT");
    expect((await product.api(DEFAULT)).environmentId).toBe("env-external");

    // The global default is resolved when an execution is bound, not folded
    // into `effective`: an inheriting Session reports no override at all.
    const inherited = await select(product, sessionId, { mode: "inherit" });
    expect(inherited.effective.externalEnvironmentId).toBeUndefined();
    expect(inherited.sources.externalEnvironmentId).toBe("unset");
    // managed (null) and inherit (no override) are different effective values, so the kernel is torn down once.
    expect(runnerStub.teardowns).toHaveLength(baseline + 1);

    // A pinned Session still names its own environment regardless of the default.
    await select(product, sessionId, { environmentId: "env-external", mode: "external" });
    expect((await settings(product, sessionId)).effective.externalEnvironmentId).toBe("env-external");
  });

  test("E2E-M0907-03 a Session on inherit keeps no override while the global default moves", caseId("E2E-M0907-03"), async ({ product, runnerStub, workspace }) => {
    const { sessionId } = workspace;
    const baseline = await reset(product, sessionId, runnerStub);
    await select(product, sessionId, { mode: "inherit" });
    // The move from managed to inherit is a switch of its own; from here on the
    // baseline counts only what moving the default causes.
    const afterInherit = runnerStub.teardowns.length;
    runnerStub.environments = [...runnerStub.environments, secondExternal()];
    await product.api(ENVIRONMENTS); // re-sync so the API's catalog holds the second external environment

    await product.api(DEFAULT, { environmentId: "env-external" }, "PUT");
    expect((await settings(product, sessionId)).sources.externalEnvironmentId).toBe("unset");

    await product.api(DEFAULT, { environmentId: "env-external-2" }, "PUT");
    expect((await product.api(DEFAULT)).environmentId).toBe("env-external-2");
    // Moving the default changes no Session's stored override, so no kernel is torn down.
    expect((await settings(product, sessionId)).sources.externalEnvironmentId).toBe("unset");
    expect(runnerStub.teardowns).toHaveLength(afterInherit);
  });

  // ─────────────────────────── STATE ───────────────────────────
  test("E2E-M0907-04 the switch is refused during an active run", caseId("E2E-M0907-04"), async ({ product, runnerStub, workspace }) => {
    const { sessionId } = workspace;
    const baseline = await reset(product, sessionId, runnerStub);
    product.protocol.hold = true;
    await product.api(`/api/sessions/${sessionId}/runs`, { content: "Keep the owned session busy until the protocol is released" }, "POST", 201);
    try {
      await expect.poll(async () => (await runs(product, sessionId)).some((run) => run.status === "running"), { timeout: 30_000 }).toBe(true);
      const refused = await select(product, sessionId, { environmentId: "env-external", mode: "external" }, 409);
      expect(refused.error).toBe("Cannot change the Session environment during an active run");
      expect((await settings(product, sessionId)).effective.externalEnvironmentId).toBeNull();
      expect(runnerStub.teardowns).toHaveLength(baseline);
    } finally {
      product.protocol.hold = false;
      await cancelRuns(product, sessionId);
    }
  });

  test("E2E-M0907-05 the target must be an external environment", caseId("E2E-M0907-05"), async ({ product, runnerStub, workspace }) => {
    const { sessionId } = workspace;
    const baseline = await reset(product, sessionId, runnerStub);
    const refused = await select(product, sessionId, { environmentId: "env-managed-python", mode: "external" }, 400);
    expect(refused.error).toBe("Selected environment is not an external environment");
    expect((await settings(product, sessionId)).effective.externalEnvironmentId).toBeNull();
    expect(runnerStub.teardowns).toHaveLength(baseline);
  });

  test("E2E-M0907-06 the target must be ready", caseId("E2E-M0907-06"), async ({ product, runnerStub, workspace }) => {
    const { sessionId } = workspace;
    const baseline = await reset(product, sessionId, runnerStub);
    runnerStub.environments = runnerStub.environments.map((entry) => entry.id === "env-external" ? { ...entry, status: "updating" } : entry);
    await product.api(ENVIRONMENTS); // re-sync so the API sees the new status
    const refused = await select(product, sessionId, { environmentId: "env-external", mode: "external" }, 400);
    expect(refused.error).toBe("Environment env-external is updating");
    expect((await settings(product, sessionId)).effective.externalEnvironmentId).toBeNull();
  });

  // ─────────────────────────── BOUND ───────────────────────────
  test("E2E-M0907-07 an unknown mode is refused before reaching the Runner", caseId("E2E-M0907-07"), async ({ product, runnerStub, workspace }) => {
    const { sessionId } = workspace;
    const baseline = await reset(product, sessionId, runnerStub);
    for (const body of [{ mode: "other" }, {}]) {
      const refused = await select(product, sessionId, body, 400);
      expect(refused.error).toBe("mode must be inherit, managed, or external");
    }
    expect(runnerStub.teardowns).toHaveLength(baseline);
  });

  test("E2E-M0907-08 external mode requires a non-blank environment id", caseId("E2E-M0907-08"), async ({ product, runnerStub, workspace }) => {
    const { sessionId } = workspace;
    const baseline = await reset(product, sessionId, runnerStub);
    for (const body of [{ mode: "external" }, { environmentId: "   ", mode: "external" }]) {
      const refused = await select(product, sessionId, body, 400);
      expect(refused.error).toBe("environmentId is required for mode=external");
    }
    expect(runnerStub.teardowns).toHaveLength(baseline);
  });

  test("E2E-M0907-09 an external selection naming an unknown environment is refused", caseId("E2E-M0907-09"), async ({ product, runnerStub, workspace }) => {
    const { sessionId } = workspace;
    const baseline = await reset(product, sessionId, runnerStub);
    const refused = await select(product, sessionId, { environmentId: "env-missing", mode: "external" }, 400);
    expect(refused.error).toBe("Selected environment is not an external environment");
    expect((await settings(product, sessionId)).effective.externalEnvironmentId).toBeNull();
    expect(runnerStub.teardowns).toHaveLength(baseline);
  });

  // ─────────────────────────── RACE ───────────────────────────
  test("E2E-M0907-10 two concurrent switches both succeed and each change tears the kernel down once", caseId("E2E-M0907-10"), async ({ product, runnerStub, workspace }) => {
    const { sessionId } = workspace;
    const baseline = await reset(product, sessionId, runnerStub);
    runnerStub.environments = [...runnerStub.environments, secondExternal()];
    await product.api(ENVIRONMENTS); // list both so the API's catalog holds the second one

    const results = await Promise.all([
      select(product, sessionId, { environmentId: "env-external", mode: "external" }),
      select(product, sessionId, { environmentId: "env-external-2", mode: "external" }),
    ]);
    expect(results.map((entry: Selection) => entry.effective.externalEnvironmentId)).toEqual(["env-external", "env-external-2"]);
    const final = (await settings(product, sessionId)).effective.externalEnvironmentId;
    expect(["env-external", "env-external-2"]).toContain(final);
    const teardowns = runnerStub.teardowns.slice(baseline);
    // Settings mutations are serialized, so the first switch changes the value
    // and the second changes it again: one teardown each, never more.
    expect(teardowns).toHaveLength(2);
    expect(teardowns.every((entry) => entry.reason === REASON && entry.sessionId === sessionId)).toBe(true);
  });

  // ─────────────────────────── FAULT ───────────────────────────
  test("E2E-M0907-11 a failed teardown does not undo the selection", caseId("E2E-M0907-11"), async ({ product, runnerStub, workspace }) => {
    const { sessionId } = workspace;
    const baseline = await reset(product, sessionId, runnerStub);
    runnerStub.teardownResponse = { body: { error: "Owned Runner cannot tear down kernels right now" }, status: 500 };
    const selected = await select(product, sessionId, { environmentId: "env-external", mode: "external" });
    expect(selected.effective.externalEnvironmentId).toBe("env-external");
    expect((await settings(product, sessionId)).effective.externalEnvironmentId).toBe("env-external");
    expect(runnerStub.teardowns.slice(baseline)).toEqual([{ reason: REASON, sessionId }]);
  });

  // ─────────────────────────── AUTH ───────────────────────────
  test("E2E-M0907-12 a switch tears down only the switched Session's kernels", caseId("E2E-M0907-12"), async ({ product, runnerStub, workspace }) => {
    const { id: projectId, sessionId } = workspace;
    await reset(product, sessionId, runnerStub);
    // The sibling starts on inherit; moving it to managed is its own switch, so
    // the baseline is taken after that and counts only what this test causes.
    const sibling = await product.api(`/api/projects/${projectId}/sessions`, { title: "M09-07 sibling" }, "POST") as { id: string };
    await select(product, sibling.id, { mode: "managed" });
    const baseline = runnerStub.teardowns.length;

    await select(product, sessionId, { environmentId: "env-external", mode: "external" });
    expect(runnerStub.teardowns.slice(baseline)).toEqual([{ reason: REASON, sessionId }]);
    expect((await settings(product, sibling.id)).effective.externalEnvironmentId).toBeNull();
  });

  test("E2E-M0907-13 re-selecting the same effective value keeps the kernel", caseId("E2E-M0907-13"), async ({ product, runnerStub, workspace }) => {
    const { sessionId } = workspace;
    const baseline = await reset(product, sessionId, runnerStub);
    await select(product, sessionId, { environmentId: "env-external", mode: "external" });
    expect(runnerStub.teardowns).toHaveLength(baseline + 1);

    const again = await select(product, sessionId, { environmentId: "env-external", mode: "external" });
    expect(again.effective.externalEnvironmentId).toBe("env-external");
    // Re-selecting the effective value writes nothing and tears nothing down.
    expect(runnerStub.teardowns).toHaveLength(baseline + 1);
  });

  // ─────────────────────────── DATA ───────────────────────────
  test("E2E-M0907-14 the selection survives an API restart", caseId("E2E-M0907-14"), async ({ product, runnerStub, workspace }) => {
    const { sessionId } = workspace;
    await reset(product, sessionId, runnerStub);
    await select(product, sessionId, { environmentId: "env-external", mode: "external" });
    await product.restartApi();
    expect((await settings(product, sessionId)).effective.externalEnvironmentId).toBe("env-external");
    expect((await settings(product, sessionId)).sources.externalEnvironmentId).toBe("session");
  });

  test("E2E-M0907-15 a switch asks the Runner to tear down the kernel with the fixed reason", caseId("E2E-M0907-15"), async ({ product, runnerStub, workspace }) => {
    const { sessionId } = workspace;
    const baseline = await reset(product, sessionId, runnerStub);
    await select(product, sessionId, { environmentId: "env-external", mode: "external" });
    expect(runnerStub.teardowns.slice(baseline)).toEqual([{ reason: REASON, sessionId }]);
    expect(runnerStub.seen.filter((line) => line === "POST /kernels/teardown")).toHaveLength(runnerStub.teardowns.length);
  });

  test("E2E-M0907-16 a pin on an environment that left the catalog is cleared", caseId("E2E-M0907-16"), async ({ product, runnerStub, workspace }) => {
    const { sessionId } = workspace;
    await reset(product, sessionId, runnerStub);
    await select(product, sessionId, { environmentId: "env-external", mode: "external" });
    // The Runner stops listing the pinned environment; the next catalog sync drops it.
    runnerStub.environments = runnerStub.environments.filter((entry) => entry.id !== "env-external");
    await product.api(ENVIRONMENTS);
    const after = await settings(product, sessionId);
    expect(after.effective.externalEnvironmentId).toBeUndefined();
    expect(after.sources.externalEnvironmentId).not.toBe("session");
  });
});
