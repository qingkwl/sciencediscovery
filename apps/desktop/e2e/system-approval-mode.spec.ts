/**
 * E2E-META
 * Purpose: Verify approval mode switching and its effect on later actions through the Desktop product flow.
 * Steps:
 *   1. Verify that each approval mode applies its rule to later actions, that a switch while a run is waiting settles pending cards per policy, and that sibling sessions keep their own mode.
 *   2. Verify that invalid or mixed switch requests leave the session untouched, that re-selecting the current mode is a no-op, and that the Auto allowlist approves reads but still asks for writes and high-risk commands.
 *   3. Verify that a double switch records one audit entry, that a failed switch request leaves the UI on the previous mode, and that the switch survives an API restart with its audit entry on the run timeline.
 * Environment: Desktop Chromium with a loopback Control API and an isolated Store, driven by the API's own native agent loop against a deterministic local model. No external Swarm or Hyperbot deployment is required.
 * Type: mocked
 * LLM: Deterministic local model responses when a test sends a turn.
 * WebSearch: None.
 * PaperSources: None.
 * MCP: None.
 * OtherExternal: No external service calls required.
 * Credentials: Generated test credentials only.
 * CostSideEffects: Uses test-owned loopback services, app state and temporary files.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Page } from "@playwright/test";
import { test, expect, type Product } from "./system-fixture.js";

// The native executor is the API's own agent loop talking to the fixture's
// OpenAI-compatible model directly; it needs no external Swarm or Hyperbot
// deployment, so the approval flow under test is the product's own
// `requestPermission` path (store.ts) end to end.
test.use({ productEnvironment: { SCIENCE_AGENT_EXECUTOR: "native" } });

const TAGS = ["@category:st", "@status:reviewed", "@isolation:global", "@os:macos", "@arch:arm64", "@model:mock", "@mocked"];
const MODES = { ask: "ask_for_dangerous", auto: "auto", full: "always_allow" } as const;
type Mode = (typeof MODES)[keyof typeof MODES];
const LABEL: Record<Mode, string> = { ask_for_dangerous: "Ask for approval", auto: "Auto approve", always_allow: "Full access" };
const TITLE = "Approval mode";
const caseId = (id: string) => ({ annotation: { type: "case", description: id } });

/** Open the owned session by its sidebar title after a reload. */
async function openSession(page: Page) {
  await page.reload();
  await page.locator(".side-session").filter({ hasText: TITLE }).click();
  await expect(page.locator(".side-row.is-active .side-session-name")).toHaveText(TITLE);
}

/** Pick a mode from the composer's permission flyout and wait for the label. */
async function pickMode(page: Page, mode: Mode) {
  await page.locator(".composer-permission").click();
  await page.locator(".session-menu-flyout").getByRole("button", { name: LABEL[mode], exact: true }).click();
  await expect(page.locator(".composer-permission")).toHaveText(LABEL[mode]);
}

/** Send one turn whose only tool call is `run_shell` with the given command. */
async function sendShell(product: Product, page: Page, command: string) {
  product.protocol.toolCalls.push({ name: "run_shell", arguments: { command } });
  await page.locator(".composer textarea").fill("Run the owned command");
  await page.getByRole("button", { name: "Send", exact: true }).click();
}

/** The owned session's workspace on disk (the path the product's Runner uses). */
function workspaceDir(product: Product, projectId: string, sessionId: string) {
  return resolve(product.data, "projects", projectId, "sessions", sessionId, "workspace");
}

/** Seed a plain file in the owned workspace so a read has a real target.
 *  The Auto policy resolves a path through `realpath`; a missing file under
 *  the fixture's `/tmp` workspace (a symlink on macOS) cannot be proven inside
 *  the workspace and asks instead of allowing — a fixture artefact, not the
 *  product behaviour under test. */
async function seedWorkspaceFile(product: Product, projectId: string, sessionId: string, name: string) {
  const directory = workspaceDir(product, projectId, sessionId);
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, name), "owned sentinel\n");
  return directory;
}

async function pendingRequests(product: Product, sessionId: string) {
  const requests = await product.api(`/api/permission-requests?sessionId=${sessionId}`);
  return (requests as Array<{ id: string; state: string; decisionEpochId?: string }>)
    .filter((request) => request.state === "pending");
}

/** Resolve once the owned session has exactly `count` pending permission requests. */
async function waitForPending(product: Product, sessionId: string, count: number) {
  await expect.poll(async () => (await pendingRequests(product, sessionId)).length, { timeout: 30_000 }).toBe(count);
}

/** Resolve once the owned session's newest run reaches `status`. */
async function waitForRun(product: Product, sessionId: string, status: string) {
  await expect.poll(async () => (await product.api(`/api/sessions/${sessionId}/runs`)).at(-1)?.status, { timeout: 45_000 }).toBe(status);
}

/** Stop every active run of the owned session and wait until none is left.
 *  Mirrors the fixture's own teardown (system-fixture.ts:259-265) so a card
 *  left waiting on a Runner that this host does not have cannot keep the
 *  Project undeletable (409) and mask the test's real result. */
async function cancelRuns(product: Product, sessionId: string) {
  const path = `/api/sessions/${sessionId}/runs`;
  const active = (run: { status: string }) => ["queued", "running", "blocked"].includes(run.status);
  const runs = (await product.api(path).catch(() => [])) as Array<{ id: string; status: string }>;
  for (const run of [...runs].reverse().filter(active)) {
    await product.api(`${path}/${run.id}/cancel`, {}, "POST").catch(() => {});
  }
  await expect.poll(async () => ((await product.api(path).catch(() => [])) as Array<{ id: string; status: string }>).filter(active).map((run) => run.id),
    { timeout: 30_000 }).toEqual([]);
}

test.describe("M09-01 approval mode and switching while running, through the Desktop product flow", { tag: TAGS }, () => {
  test("E2E-M0901-01 switching to Full access through the composer control persists across a reload", caseId("E2E-M0901-01"), async ({ page, product, workspace }) => {
    const path = `/api/sessions/${workspace.sessionId}`;
    await product.api(path, { title: TITLE }, "PATCH");
    await product.api(path, { approvalMode: MODES.ask }, "PATCH");
    await openSession(page);
    const before = await product.api(path);
    await pickMode(page, MODES.full);
    const after = await product.api(path);
    expect(after.approvalMode).toBe(MODES.full);
    expect(after.permissionEpochId).not.toBe(before.permissionEpochId);
    await openSession(page);
    await expect(page.locator(".composer-permission")).toHaveText(LABEL.always_allow);
    expect((await product.api(path)).approvalMode).toBe(MODES.full);
    await product.api(path, { approvalMode: MODES.ask }, "PATCH");
  });

  test("E2E-M0901-02 Auto approves a read-only command with an audit record and no card", caseId("E2E-M0901-02"), async ({ page, product, workspace }) => {
    const path = `/api/sessions/${workspace.sessionId}`;
    await product.api(path, { title: TITLE }, "PATCH");
    await product.api(path, { approvalMode: MODES.auto }, "PATCH");
    await openSession(page);
    try {
      await seedWorkspaceFile(product, workspace.id, workspace.sessionId, "owned-read.txt");
      await sendShell(product, page, "cat owned-read.txt");
      await expect(page.locator(".permission-card")).toHaveCount(0);
      await waitForRun(product, workspace.sessionId, "completed");
      const authorizations = await product.api(`/api/sessions/${workspace.sessionId}/permission-authorizations`);
      const auto = (authorizations as Array<{ source: string; approvalMode?: string }>)
        .filter((record) => record.source === "auto");
      expect(auto.length).toBeGreaterThan(0);
      expect(auto.every((record) => record.approvalMode === MODES.auto)).toBe(true);
    } finally {
      await product.api(path, { approvalMode: MODES.ask }, "PATCH");
    }
  });

  // ─────────────────────────── STATE ───────────────────────────
  test("E2E-M0901-03 cycling ask → auto → full → ask advances the epoch on every switch", caseId("E2E-M0901-03"), async ({ page, product, workspace }) => {
    const path = `/api/sessions/${workspace.sessionId}`;
    await product.api(path, { title: TITLE }, "PATCH");
    await product.api(path, { approvalMode: MODES.ask }, "PATCH");
    await openSession(page);
    const epochs: string[] = [];
    try {
      for (const mode of [MODES.auto, MODES.full, MODES.ask]) {
        const before = await product.api(path);
        await pickMode(page, mode);
        const after = await product.api(path);
        expect(after.approvalMode).toBe(mode);
        expect(after.permissionEpochId).not.toBe(before.permissionEpochId);
        epochs.push(after.permissionEpochId);
      }
      expect(new Set(epochs).size).toBe(3);
    } finally {
      await product.api(path, { approvalMode: MODES.ask }, "PATCH");
    }
  });

  test("E2E-M0901-04 switching to Full access while a card is pending settles that card as allowed", caseId("E2E-M0901-04"), async ({ page, product, workspace }) => {
    const path = `/api/sessions/${workspace.sessionId}`;
    await product.api(path, { title: TITLE }, "PATCH");
    await product.api(path, { approvalMode: MODES.ask }, "PATCH");
    await openSession(page);
    try {
      await seedWorkspaceFile(product, workspace.id, workspace.sessionId, "owned-settled.txt");
      await sendShell(product, page, "rm owned-settled.txt");
      await waitForPending(product, workspace.sessionId, 1);
      await expect(page.locator(".permission-card")).toHaveCount(1);
      const pendingId = (await pendingRequests(product, workspace.sessionId))[0]!.id;
      await pickMode(page, MODES.full);
      await expect(page.locator(".permission-card")).toHaveCount(0);
      await expect.poll(async () => {
        const request = (await product.api(`/api/permission-requests?sessionId=${workspace.sessionId}`))
          .find((entry: { id: string }) => entry.id === pendingId);
        return request?.state;
      }).toBe("allowed");
      expect((await product.api(path)).approvalMode).toBe(MODES.full);
    } finally {
      await cancelRuns(product, workspace.sessionId);
      await product.api(path, { approvalMode: MODES.ask }, "PATCH").catch(() => {});
    }
  });

  test("E2E-M0901-05 switching to Auto while a card is pending leaves that card pending", caseId("E2E-M0901-05"), async ({ page, product, workspace }) => {
    const path = `/api/sessions/${workspace.sessionId}`;
    await product.api(path, { title: TITLE }, "PATCH");
    await product.api(path, { approvalMode: MODES.ask }, "PATCH");
    await openSession(page);
    try {
      await seedWorkspaceFile(product, workspace.id, workspace.sessionId, "owned-kept.txt");
      await sendShell(product, page, "rm owned-kept.txt");
      await waitForPending(product, workspace.sessionId, 1);
      const pendingId = (await pendingRequests(product, workspace.sessionId))[0]!.id;
      await pickMode(page, MODES.auto);
      await expect(page.locator(".permission-card")).toHaveCount(1);
      const request = (await product.api(`/api/permission-requests?sessionId=${workspace.sessionId}`))
        .find((entry: { id: string }) => entry.id === pendingId);
      expect(request?.state).toBe("pending");
      expect((await product.api(path)).approvalMode).toBe(MODES.auto);
    } finally {
      await cancelRuns(product, workspace.sessionId);
      await product.api(path, { approvalMode: MODES.ask }, "PATCH").catch(() => {});
    }
  });

  // ─────────────────────────── BOUND ───────────────────────────
  test("E2E-M0901-06 a mixed, an invalid and an unknown-target switch leave the session untouched", caseId("E2E-M0901-06"), async ({ page, product, workspace }) => {
    const path = `/api/sessions/${workspace.sessionId}`;
    await product.api(path, { title: TITLE }, "PATCH");
    await product.api(path, { approvalMode: MODES.ask }, "PATCH");
    await openSession(page);
    const before = await product.api(path);
    // Mixed: the mode must travel alone; the refusal names the rule.
    const mixed = await product.api(path, { approvalMode: MODES.full, title: "renamed" }, "PATCH")
      .then(() => "fulfilled", (error: Error) => error.message);
    expect(mixed).toContain("approvalMode must be changed in a dedicated request");
    // Invalid: the store refuses the value before any epoch is created.
    const invalid = await product.api(path, { approvalMode: "yolo" }, "PATCH")
      .then(() => "fulfilled", (error: Error) => error.message);
    expect(invalid).toContain("Invalid approval mode");
    // Unknown target: nothing to switch.
    const unknown = await product.api("/api/sessions/no-such-session", { approvalMode: MODES.full }, "PATCH")
      .then(() => "fulfilled", (error: Error) => error.message);
    expect(unknown).toContain("Session not found");
    const after = await product.api(path);
    expect(after.approvalMode).toBe(MODES.ask);
    expect(after.permissionEpochId).toBe(before.permissionEpochId);
    expect(after.title).toBe(TITLE);
    // The composer still shows the mode that was in force before the refused switches.
    await expect(page.locator(".composer-permission")).toHaveText(LABEL.ask_for_dangerous);
    // No run exists yet, so there is no timeline to read the audit entry from;
    // the switch guard (previous !== requested) is what keeps the epoch stable,
    // and the invalid value never reaches it. The audit path itself is covered
    // by E2E-M0901-09 on a session with a run.
  });

  test("E2E-M0901-07 re-selecting the mode already in force is a no-op that keeps the epoch", caseId("E2E-M0901-07"), async ({ page, product, workspace }) => {
    const path = `/api/sessions/${workspace.sessionId}`;
    await product.api(path, { title: TITLE }, "PATCH");
    await product.api(path, { approvalMode: MODES.auto }, "PATCH");
    await openSession(page);
    try {
      // Give the session a run so a switch would have a timeline to write to.
      await seedWorkspaceFile(product, workspace.id, workspace.sessionId, "owned-epoch.txt");
      await sendShell(product, page, "cat owned-epoch.txt");
      await waitForRun(product, workspace.sessionId, "completed");
      const runId = ((await product.api(`/api/sessions/${workspace.sessionId}/runs`)) as Array<{ id: string }>).at(-1)!.id;
      const eventsPath = `/api/sessions/${workspace.sessionId}/runs/${runId}/events`;
      const before = await product.api(path);
      const eventsBefore = ((await product.api(eventsPath)) as unknown[]).length;
      await pickMode(page, MODES.auto);
      const after = await product.api(path);
      expect(after.approvalMode).toBe(MODES.auto);
      expect(after.permissionEpochId).toBe(before.permissionEpochId);
      // Each stored event wraps the stream event: the type lives at `.event.type`.
      const events = (await product.api(eventsPath)) as Array<{ event: { type: string } }>;
      expect(events.length).toBe(eventsBefore);
      expect(events.filter((entry) => entry.event.type === "session.approval_mode.changed")).toEqual([]);
      await expect(page.locator(".composer-permission")).toHaveText(LABEL.auto);
    } finally {
      await cancelRuns(product, workspace.sessionId);
      await product.api(path, { approvalMode: MODES.ask }, "PATCH").catch(() => {});
    }
  });

  test("E2E-M0901-08 Auto allows a read-only command but still asks for a write and a high-risk command", caseId("E2E-M0901-08"), async ({ page, product, workspace }) => {
    const path = `/api/sessions/${workspace.sessionId}`;
    const authorizationsPath = `/api/sessions/${workspace.sessionId}/permission-authorizations`;
    const autoCount = async () =>
      ((await product.api(authorizationsPath)) as Array<{ source: string }>).filter((record) => record.source === "auto").length;
    await product.api(path, { title: TITLE }, "PATCH");
    await product.api(path, { approvalMode: MODES.auto }, "PATCH");
    await openSession(page);
    try {
      await seedWorkspaceFile(product, workspace.id, workspace.sessionId, "owned-write.txt");
      // Read-only: allowed with one audit record and no card.
      await sendShell(product, page, "cat owned-write.txt");
      await expect(page.locator(".permission-card")).toHaveCount(0);
      await waitForRun(product, workspace.sessionId, "completed");
      const afterRead = await autoCount();
      expect(afterRead).toBeGreaterThanOrEqual(1);
      // Write: the Auto preset asks; the card carries the command.
      await sendShell(product, page, "rm owned-write.txt");
      await waitForPending(product, workspace.sessionId, 1);
      await expect(page.locator(".permission-card")).toHaveCount(1);
      await expect(page.locator(".permission-card")).toContainText("rm owned-write.txt");
      expect(await autoCount()).toBe(afterRead);
      const writeCardId = (await pendingRequests(product, workspace.sessionId))[0]!.id;
      // Ending the run settles its card: cancelled, not left pending.
      await cancelRuns(product, workspace.sessionId);
      await expect.poll(async () => {
        const request = (await product.api(`/api/permission-requests?sessionId=${workspace.sessionId}`))
          .find((entry: { id: string }) => entry.id === writeCardId);
        return request?.state;
      }).toBe("cancelled");
      expect(await pendingRequests(product, workspace.sessionId)).toEqual([]);
      // High-risk: asked for its own rule; the command text names the hazard.
      await sendShell(product, page, "shutdown -h now");
      await waitForPending(product, workspace.sessionId, 1);
      await expect(page.locator(".permission-card")).toHaveCount(1);
      await expect(page.locator(".permission-card")).toContainText("shutdown -h now");
      expect(await autoCount()).toBe(afterRead);
    } finally {
      await cancelRuns(product, workspace.sessionId);
      await product.api(path, { approvalMode: MODES.ask }, "PATCH").catch(() => {});
    }
  });

  // ─────────────────────────── RACE ───────────────────────────
  test("E2E-M0901-09 two concurrent switches to the same mode leave one epoch and one audit entry", caseId("E2E-M0901-09"), async ({ page, product, workspace }) => {
    const path = `/api/sessions/${workspace.sessionId}`;
    await product.api(path, { title: TITLE }, "PATCH");
    await product.api(path, { approvalMode: MODES.auto }, "PATCH");
    await openSession(page);
    try {
      // Give the session a completed run so the switch has a timeline to write
      // its audit entry to. Auto lets the read through without a card; ask
      // would block on it.
      await seedWorkspaceFile(product, workspace.id, workspace.sessionId, "owned-race.txt");
      await sendShell(product, page, "cat owned-race.txt");
      await waitForRun(product, workspace.sessionId, "completed");
      await product.api(path, { approvalMode: MODES.ask }, "PATCH");
      const runId = ((await product.api(`/api/sessions/${workspace.sessionId}/runs`)) as Array<{ id: string }>).at(-1)!.id;
      const eventsPath = `/api/sessions/${workspace.sessionId}/runs/${runId}/events`;
      const auditCount = async () =>
        ((await product.api(eventsPath)) as Array<{ event: { type: string } }>).filter((entry) => entry.event.type === "session.approval_mode.changed").length;
      // The switch to ask above is itself recorded; count from there so only
      // the two concurrent requests are measured.
      const baseline = await auditCount();
      const before = await product.api(path);
      // Fire both switches without waiting for the first; a double-click on the
      // composer control or two clients sharing the session looks like this.
      const responses = await Promise.all([
        product.api(path, { approvalMode: MODES.full }, "PATCH").then(() => "fulfilled", (error: Error) => error.message),
        product.api(path, { approvalMode: MODES.full }, "PATCH").then(() => "fulfilled", (error: Error) => error.message),
      ]);
      expect(responses).toEqual(["fulfilled", "fulfilled"]);
      const after = await product.api(path);
      expect(after.approvalMode).toBe(MODES.full);
      expect(after.permissionEpochId).not.toBe(before.permissionEpochId);
      // Each stored event wraps the stream event: the type lives at `.event.type`.
      // The stream event is flat: approvalMode / permissionEpochId /
      // previousApprovalMode sit beside `type`, not under a payload key.
      const events = (await product.api(eventsPath)) as Array<{ event: { type: string; approvalMode?: string; permissionEpochId?: string; previousApprovalMode?: string } }>;
      const switches = events.filter((entry) => entry.event.type === "session.approval_mode.changed").map((entry) => entry.event);
      // Whichever request lands second must find the mode already in force and
      // write nothing: exactly one entry more than the baseline, bound to the
      // one epoch now in force.
      expect(switches.length - baseline).toBe(1);
      expect(switches.at(-1)!.permissionEpochId).toBe(after.permissionEpochId);
      expect(switches.at(-1)!.previousApprovalMode).toBe(MODES.ask);
      expect(switches.at(-1)!.approvalMode).toBe(MODES.full);
      // One audit entry bound to the one epoch in force is the whole evidence
      // that the second request found the mode already set and wrote nothing.
    } finally {
      await cancelRuns(product, workspace.sessionId);
      await product.api(path, { approvalMode: MODES.ask }, "PATCH").catch(() => {});
    }
  });

  test("E2E-M0901-10 a switch the API refuses leaves the composer on the previous mode", caseId("E2E-M0901-10"), async ({ page, product, workspace }) => {
    const path = `/api/sessions/${workspace.sessionId}`;
    await product.api(path, { title: TITLE }, "PATCH");
    await product.api(path, { approvalMode: MODES.auto }, "PATCH");
    await openSession(page);
    try {
      await expect(page.locator(".composer-permission")).toHaveText(LABEL.auto);
      // The picker reads the mode back from the reply (use-workspace.ts
      // setApprovalMode): a refused write must not leave the control claiming
      // a mode the session does not have.
      let refused = 0;
      await page.route(`**/api/sessions/${workspace.sessionId}`, async (route) => {
        if (route.request().method() !== "PATCH") return route.continue();
        refused += 1;
        await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Internal server error" }) });
      });
      await page.locator(".composer-permission").click();
      await page.locator(".session-menu-flyout").getByRole("button", { name: LABEL.always_allow, exact: true }).click();
      await expect.poll(() => refused, { timeout: 10_000 }).toBe(1);
      await expect(page.locator(".composer-permission")).toHaveText(LABEL.auto);
      const session = await product.api(path);
      expect(session.approvalMode).toBe(MODES.auto);
      // A later good switch still lands: the refusal left nothing stuck.
      await page.unroute(`**/api/sessions/${workspace.sessionId}`);
      await pickMode(page, MODES.full);
      expect((await product.api(path)).approvalMode).toBe(MODES.full);
    } finally {
      await cancelRuns(product, workspace.sessionId);
      await product.api(path, { approvalMode: MODES.ask }, "PATCH").catch(() => {});
    }
  });

  // ─────────────────────────── FAULT ───────────────────────────
  test("E2E-M0901-11 a switch survives an API restart with its audit entry on the run timeline", caseId("E2E-M0901-11"), async ({ page, product, workspace }) => {
    const path = `/api/sessions/${workspace.sessionId}`;
    await product.api(path, { title: TITLE }, "PATCH");
    await product.api(path, { approvalMode: MODES.auto }, "PATCH");
    await openSession(page);
    try {
      await seedWorkspaceFile(product, workspace.id, workspace.sessionId, "owned-restart.txt");
      await sendShell(product, page, "cat owned-restart.txt");
      await waitForRun(product, workspace.sessionId, "completed");
      await product.api(path, { approvalMode: MODES.ask }, "PATCH");
      const runId = ((await product.api(`/api/sessions/${workspace.sessionId}/runs`)) as Array<{ id: string }>).at(-1)!.id;
      const eventsPath = `/api/sessions/${workspace.sessionId}/runs/${runId}/events`;
      const epochPath = `/api/sessions/${workspace.sessionId}/permission-epoch`;
      await pickMode(page, MODES.full);
      const switched = await product.api(path);
      expect(switched.approvalMode).toBe(MODES.full);
      const epochBefore = await product.api(epochPath) as { id: string; reason: string };
      expect(epochBefore.id).toBe(switched.permissionEpochId);
      expect(epochBefore.reason).toBe("Approval mode changed to always_allow");
      // The process that served the switch is gone; the next one reads the
      // same Store, so the mode, the epoch and the timeline entry must all
      // come back from disk rather than from memory.
      await product.restartApi();
      const reloaded = await product.api(path);
      expect(reloaded.approvalMode).toBe(MODES.full);
      expect(reloaded.permissionEpochId).toBe(switched.permissionEpochId);
      const epochAfter = await product.api(epochPath) as { id: string; reason: string };
      expect(epochAfter.id).toBe(epochBefore.id);
      expect(epochAfter.reason).toBe(epochBefore.reason);
      const events = (await product.api(eventsPath)) as Array<{ event: { type: string; approvalMode?: string; permissionEpochId?: string } }>;
      const audit = events.filter((entry) => entry.event.type === "session.approval_mode.changed").map((entry) => entry.event);
      expect(audit.length).toBeGreaterThan(0);
      expect(audit.at(-1)!.approvalMode).toBe(MODES.full);
      expect(audit.at(-1)!.permissionEpochId).toBe(switched.permissionEpochId);
      // And the composer, after its own reload, shows the persisted mode.
      await openSession(page);
      await expect(page.locator(".composer-permission")).toHaveText(LABEL.always_allow);
    } finally {
      await cancelRuns(product, workspace.sessionId);
      await product.api(path, { approvalMode: MODES.ask }, "PATCH").catch(() => {});
    }
  });

  test("E2E-M0901-12 switching with no reachable Runner still succeeds and leaves no memory-lost marker", caseId("E2E-M0901-12"), async ({ page, product, workspace }) => {
    const path = `/api/sessions/${workspace.sessionId}`;
    const epochPath = `/api/sessions/${workspace.sessionId}/permission-epoch`;
    await product.api(path, { title: TITLE }, "PATCH");
    await product.api(path, { approvalMode: MODES.ask }, "PATCH");
    await openSession(page);
    try {
      // This host has no Runner: the kernel teardown the switch tries first
      // cannot reach one. The switch must still answer and still take effect.
      await pickMode(page, MODES.auto);
      const switched = await product.api(path);
      expect(switched.approvalMode).toBe(MODES.auto);
      const epoch = await product.api(epochPath) as { id: string; reason: string; memoryLostReason?: string };
      expect(epoch.id).toBe(switched.permissionEpochId);
      expect(epoch.reason).toBe("Approval mode changed to auto");
      // With no kernel count to report there was no memory to lose, so the
      // epoch carries no memory-lost marker: a reader must not be told the
      // Session forgot something it never had.
      expect(epoch.memoryLostReason).toBeUndefined();
      await expect(page.locator(".composer-permission")).toHaveText(LABEL.auto);
    } finally {
      await cancelRuns(product, workspace.sessionId);
      await product.api(path, { approvalMode: MODES.ask }, "PATCH").catch(() => {});
    }
  });

  // ─────────────────────────── AUTH ───────────────────────────
  test("E2E-M0901-13 switching one session leaves a sibling session's mode and epoch untouched", caseId("E2E-M0901-13"), async ({ page, product, workspace }) => {
    const path = `/api/sessions/${workspace.sessionId}`;
    await product.api(path, { title: TITLE }, "PATCH");
    await product.api(path, { approvalMode: MODES.ask }, "PATCH");
    // A second Session under the same Project: the mode is the Session's own
    // state, so a switch on one must not reach the other.
    const sibling = await product.api(`/api/projects/${workspace.id}/sessions`, { title: "M09-01 sibling" }, "POST") as { id: string };
    const siblingPath = `/api/sessions/${sibling.id}`;
    await product.api(siblingPath, { approvalMode: MODES.auto }, "PATCH");
    await openSession(page);
    try {
      const siblingBefore = await product.api(siblingPath);
      expect(siblingBefore.approvalMode).toBe(MODES.auto);
      await pickMode(page, MODES.full);
      expect((await product.api(path)).approvalMode).toBe(MODES.full);
      const siblingAfter = await product.api(siblingPath);
      expect(siblingAfter.approvalMode).toBe(MODES.auto);
      expect(siblingAfter.permissionEpochId).toBe(siblingBefore.permissionEpochId);
      // The other way round: the sibling switches, the owned session holds.
      await product.api(siblingPath, { approvalMode: MODES.ask }, "PATCH");
      expect((await product.api(path)).approvalMode).toBe(MODES.full);
      await expect(page.locator(".composer-permission")).toHaveText(LABEL.always_allow);
    } finally {
      await cancelRuns(product, workspace.sessionId);
      await product.api(path, { approvalMode: MODES.ask }, "PATCH").catch(() => {});
      await product.api(siblingPath, { approvalMode: MODES.ask }, "PATCH").catch(() => {});
    }
  });

  test("E2E-M0901-14 Full access still asks for a host-directory grant, before and after a pending card", caseId("E2E-M0901-14"), async ({ page, product, workspace }) => {
    const path = `/api/sessions/${workspace.sessionId}`;
    const requestsPath = `/api/sessions/${workspace.sessionId}/permission-requests`;
    const ask = (body: { action: string; resource: string; summary: string }) =>
      product.api(requestsPath, body, "POST") as Promise<{ allowed: boolean; authorization?: { source: string }; request?: { id: string; state: string } }>;
    await product.api(path, { title: TITLE }, "PATCH");
    await product.api(path, { approvalMode: MODES.ask }, "PATCH");
    await openSession(page);
    try {
      // Under ask, both kinds of request wait for a card.
      const directoryUnderAsk = await ask({ action: "directory", resource: "sandbox-directory:owned", summary: "Read-only host directory for the owned run." });
      expect(directoryUnderAsk.allowed).toBe(false);
      expect(directoryUnderAsk.request!.state).toBe("pending");
      const codeUnderAsk = await ask({ action: "code", resource: "owned:code", summary: "Run the owned command." });
      expect(codeUnderAsk.allowed).toBe(false);
      // Switching to Full access settles the code card but never the directory one.
      await pickMode(page, MODES.full);
      await expect.poll(async () => {
        const all = (await product.api(`/api/permission-requests?sessionId=${workspace.sessionId}`)) as Array<{ id: string; state: string }>;
        return all.find((entry) => entry.id === codeUnderAsk.request!.id)?.state;
      }).toBe("allowed");
      const directoryAfter = ((await product.api(`/api/permission-requests?sessionId=${workspace.sessionId}`)) as Array<{ id: string; state: string }>)
        .find((entry) => entry.id === directoryUnderAsk.request!.id);
      expect(directoryAfter?.state).toBe("pending");
      // Under Full access a new directory request still asks; a new code one does not.
      const directoryUnderFull = await ask({ action: "directory", resource: "sandbox-directory:owned-2", summary: "Read-only host directory for the owned run." });
      expect(directoryUnderFull.allowed).toBe(false);
      expect(directoryUnderFull.request!.state).toBe("pending");
      const codeUnderFull = await ask({ action: "code", resource: "owned:code-2", summary: "Run the owned command." });
      expect(codeUnderFull.allowed).toBe(true);
      expect(codeUnderFull.authorization!.source).toBe("always_allow");
      // These requests were raised through the API without a tool call, so
      // they belong to no assistant turn and the composer draws no card for
      // them (AssistantTurn.tsx PendingCards). The card that a tool call
      // raises under each mode is drawn and checked by E2E-M0901-04/05/08.
    } finally {
      await cancelRuns(product, workspace.sessionId);
      await product.api(path, { approvalMode: MODES.ask }, "PATCH").catch(() => {});
    }
  });

  // ─────────────────────────── DATA ───────────────────────────
  test("E2E-M0901-15 every authorization record carries the mode and epoch it was granted under", caseId("E2E-M0901-15"), async ({ page, product, workspace }) => {
    const path = `/api/sessions/${workspace.sessionId}`;
    const authorizationsPath = `/api/sessions/${workspace.sessionId}/permission-authorizations`;
    type Record = { source: string; approvalMode: string; permissionEpochId: string; outcome: string };
    await product.api(path, { title: TITLE }, "PATCH");
    await product.api(path, { approvalMode: MODES.auto }, "PATCH");
    await openSession(page);
    try {
      await seedWorkspaceFile(product, workspace.id, workspace.sessionId, "owned-data.txt");
      const autoEpoch = (await product.api(path)).permissionEpochId as string;
      await sendShell(product, page, "cat owned-data.txt");
      await waitForRun(product, workspace.sessionId, "completed");
      const autoRecords = (await product.api(authorizationsPath)) as Record[];
      const autoGrants = autoRecords.filter((record) => record.source === "auto");
      expect(autoGrants.length).toBeGreaterThan(0);
      expect(autoGrants.every((record) => record.approvalMode === MODES.auto && record.permissionEpochId === autoEpoch && record.outcome === "allowed")).toBe(true);
      // Full access grants under its own epoch; the earlier records keep theirs.
      await pickMode(page, MODES.full);
      const fullEpoch = (await product.api(path)).permissionEpochId as string;
      expect(fullEpoch).not.toBe(autoEpoch);
      await sendShell(product, page, "cat owned-data.txt");
      await waitForRun(product, workspace.sessionId, "completed");
      // The run reaching `completed` and the authorization row landing are two
      // writes: wait for the row itself, not for the run's status.
      await expect.poll(async () =>
        ((await product.api(authorizationsPath)) as Record[]).filter((record) => record.source === "always_allow").length,
        { timeout: 15_000 }).toBeGreaterThan(0);
      const all = (await product.api(authorizationsPath)) as Record[];
      const fullGrants = all.filter((record) => record.source === "always_allow");
      expect(fullGrants.every((record) => record.approvalMode === MODES.full && record.permissionEpochId === fullEpoch)).toBe(true);
      expect(all.filter((record) => record.source === "auto").every((record) => record.permissionEpochId === autoEpoch)).toBe(true);
    } finally {
      await cancelRuns(product, workspace.sessionId);
      await product.api(path, { approvalMode: MODES.ask }, "PATCH").catch(() => {});
    }
  });

  test("E2E-M0901-16 an authorization granted under an earlier epoch does not carry into the next one", caseId("E2E-M0901-16"), async ({ page, product, workspace }) => {
    const path = `/api/sessions/${workspace.sessionId}`;
    await product.api(path, { title: TITLE }, "PATCH");
    await product.api(path, { approvalMode: MODES.auto }, "PATCH");
    await openSession(page);
    try {
      await seedWorkspaceFile(product, workspace.id, workspace.sessionId, "owned-carry.txt");
      // Auto grants the read under its epoch.
      await sendShell(product, page, "cat owned-carry.txt");
      await waitForRun(product, workspace.sessionId, "completed");
      expect(await pendingRequests(product, workspace.sessionId)).toEqual([]);
      // Ask creates a new epoch; the same read now waits for a card instead
      // of reusing the grant that belonged to the previous epoch.
      await pickMode(page, MODES.ask);
      await sendShell(product, page, "cat owned-carry.txt");
      await waitForPending(product, workspace.sessionId, 1);
      await expect(page.locator(".permission-card")).toHaveCount(1);
      const pending = (await pendingRequests(product, workspace.sessionId))[0]!;
      const askEpoch = (await product.api(path)).permissionEpochId as string;
      expect(pending.decisionEpochId).toBeUndefined();
      // Denying it records the decision against the epoch in force, not the
      // one the earlier grant lived under.
      await product.api(`/api/permission-requests/${pending.id}/decision`, { decision: "deny" }, "POST");
      await expect.poll(async () => {
        const all = (await product.api(`/api/permission-requests?sessionId=${workspace.sessionId}`)) as Array<{ id: string; state: string; decisionEpochId?: string }>;
        return all.find((entry) => entry.id === pending.id)?.state;
      }).toBe("denied");
      const decided = ((await product.api(`/api/permission-requests?sessionId=${workspace.sessionId}`)) as Array<{ id: string; decisionEpochId?: string }>)
        .find((entry) => entry.id === pending.id);
      // A decision is itself an epoch boundary (store.ts decidePermissionRequest
      // creates one): the request is settled against the epoch the decision
      // opened, which is neither the ask epoch nor the one the earlier Auto
      // grant lived under.
      expect(decided!.decisionEpochId).not.toBe(askEpoch);
      expect(decided!.decisionEpochId).toBe((await product.api(path)).permissionEpochId);
    } finally {
      await cancelRuns(product, workspace.sessionId);
      await product.api(path, { approvalMode: MODES.ask }, "PATCH").catch(() => {});
    }
  });
});
