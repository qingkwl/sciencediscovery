/**
 * E2E-META
 * Purpose: Verify permission card decisions and what each one authorizes through the Desktop product flow.
 * Steps:
 *   1. Verify that Allow once, Allow this kind and Deny each take effect on the card they answer, that a matching grant admits later requests of the same kind, and that a conversation continues after a denial.
 *   2. Verify that an expired or cancelled card cannot be authorized by a late decision, that an invalid decision or an unknown request changes nothing, and that a host-directory card refuses a matching grant.
 *   3. Verify that a repeated or late decision is refused without rewriting the first one, that a failed decision transport leaves the card pending, that a grant stays bound to its session and stops working once revoked, and that the authorization records and a revocation survive an API restart.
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
// OpenAI-compatible model directly, so the card under test is raised by the
// product's own `requestApproval` path (runs/index.ts) end to end and needs no
// external Swarm or Hyperbot deployment.
test.use({ productEnvironment: { SCIENCE_AGENT_EXECUTOR: "native" } });

const TAGS = ["@category:st", "@status:reviewed", "@isolation:global", "@os:macos", "@arch:arm64", "@model:mock", "@mocked"];
const MODES = { ask: "ask_for_dangerous", auto: "auto" } as const;
const LABEL = { ask_for_dangerous: "Ask for approval" };
const TITLE = "Permission card";
const BUTTON = { once: "Allow once", matching: "Allow this kind", deny: "Deny" };
const DECISION = { once: "allow_once", matching: "allow_matching", deny: "deny" } as const;
type Decision = (typeof DECISION)[keyof typeof DECISION];
const caseId = (id: string) => ({ annotation: { type: "case", description: id } });

/** A permission request as the API returns it. */
type Request = {
  decision?: "allowed" | "denied";
  decisionEpochId?: string;
  executionId?: string;
  id: string;
  resource: string;
  sessionId?: string;
  state: "allowed" | "cancelled" | "denied" | "expired" | "pending";
  toolCallId?: string;
};

/** An authorization record as the API returns it. */
type Authorization = {
  action: string;
  approvalMode: string;
  id: string;
  outcome: "allowed" | "denied";
  permissionEpochId: string;
  permissionGrantId?: string;
  permissionRequestId?: string;
  resource: string;
  sessionId: string;
  source: string;
  toolCallId?: string;
};

/** Open the owned session by its sidebar title after a reload. */
async function openSession(page: Page) {
  await page.reload();
  await page.locator(".side-session").filter({ hasText: TITLE }).click();
  await expect(page.locator(".side-row.is-active .side-session-name")).toHaveText(TITLE);
}

/** Put the owned session into a mode and bring the composer to it. */
async function prepare(product: Product, page: Page, sessionId: string) {
  const path = `/api/sessions/${sessionId}`;
  await product.api(path, { title: TITLE }, "PATCH");
  await product.api(path, { approvalMode: MODES.ask }, "PATCH");
  await openSession(page);
  return path;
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

/** Seed a plain file so a write command has a real target inside the workspace. */
async function seedWorkspaceFile(product: Product, projectId: string, sessionId: string, name: string) {
  const directory = workspaceDir(product, projectId, sessionId);
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, name), "owned sentinel\n");
}

/** Every permission request of the owned session. */
async function requests(product: Product, sessionId: string) {
  return (await product.api(`/api/permission-requests?sessionId=${sessionId}`)) as Request[];
}

/** Resolve once the owned session has exactly `count` pending requests; return them. */
async function waitForPending(product: Product, sessionId: string, count: number) {
  await expect.poll(async () => (await requests(product, sessionId)).filter((request) => request.state === "pending").length,
    { timeout: 30_000 }).toBe(count);
  return (await requests(product, sessionId)).filter((request) => request.state === "pending");
}

/** The owned session's runs, oldest first. */
async function runs(product: Product, sessionId: string) {
  return (await product.api(`/api/sessions/${sessionId}/runs`)) as Array<{ id: string; status: string }>;
}

/** Resolve once the owned session's newest run reaches `status`. */
async function waitForRun(product: Product, sessionId: string, status: string) {
  await expect.poll(async () => (await runs(product, sessionId)).at(-1)?.status, { timeout: 45_000 }).toBe(status);
}

/** Every authorization record of the owned session. */
async function authorizations(product: Product, sessionId: string) {
  return (await product.api(`/api/sessions/${sessionId}/permission-authorizations`)) as Authorization[];
}

/** Answer one request through the API. Returns "fulfilled" or the error message. */
async function decide(product: Product, requestId: string, decision: string) {
  return product.api(`/api/permission-requests/${requestId}/decision`, { decision }, "POST")
    .then(() => "fulfilled", (error: Error) => error.message);
}

/** Answer the card on screen with one of its three buttons. */
async function clickDecision(page: Page, button: string) {
  await page.locator(".permission-card").getByRole("button", { name: button, exact: true }).click();
}

/** Stop every active run of the owned session and wait until none is left.
 *  Mirrors the fixture's own teardown so a card left waiting cannot keep the
 *  Project undeletable (409) and mask the test's real result. */
async function cancelRuns(product: Product, sessionId: string) {
  const path = `/api/sessions/${sessionId}/runs`;
  const active = (run: { status: string }) => ["queued", "running", "blocked"].includes(run.status);
  const list = (await product.api(path).catch(() => [])) as Array<{ id: string; status: string }>;
  for (const run of [...list].reverse().filter(active)) {
    await product.api(`${path}/${run.id}/cancel`, {}, "POST").catch(() => {});
  }
  await expect.poll(async () => ((await product.api(path).catch(() => [])) as Array<{ id: string; status: string }>)
    .filter(active).map((run) => run.id), { timeout: 30_000 }).toEqual([]);
}

/** Revoke every standing grant the owned session holds. */
async function revokeGrants(product: Product, sessionId: string) {
  const grants = (await product.api("/api/permission-grants")) as Array<{ id: string; sessionId?: string; state: string }>;
  for (const grant of grants.filter((entry) => entry.sessionId === sessionId && entry.state === "active")) {
    await product.api(`/api/permission-grants/${grant.id}`, {}, "DELETE").catch(() => {});
  }
}

/** Restore the owned session to ask mode. */
async function resetMode(product: Product, sessionId: string) {
  await product.api(`/api/sessions/${sessionId}`, { approvalMode: MODES.ask }, "PATCH").catch(() => {});
}

/** Wait for an authorization record tied to `requestId` and return it. */
async function authorizationFor(product: Product, sessionId: string, requestId: string) {
  await expect.poll(async () => (await authorizations(product, sessionId)).filter((record) => record.permissionRequestId === requestId).length,
    { timeout: 15_000 }).toBeGreaterThan(0);
  return (await authorizations(product, sessionId)).find((record) => record.permissionRequestId === requestId)!;
}

test.describe("M09-02 permission card: allow once, allow this kind and deny, through the Desktop product flow", { tag: TAGS }, () => {
  // ─────────────────────────── PATH ───────────────────────────
  test("E2E-M0902-01 Allow once completes the run and records one authorization bound to that card", caseId("E2E-M0902-01"), async ({ page, product, workspace }) => {
    await prepare(product, page, workspace.sessionId);
    const { sessionId } = workspace;
    try {
      await seedWorkspaceFile(product, workspace.id, sessionId, "owned-once.txt");
      await sendShell(product, page, "rm owned-once.txt");
      const [pending] = await waitForPending(product, sessionId, 1);
      await expect(page.locator(".permission-card")).toHaveCount(1);
      await clickDecision(page, BUTTON.once);
      await waitForRun(product, sessionId, "completed");
      // The card is answered and the record names exactly that card.
      await expect.poll(async () => (await requests(product, sessionId)).find((entry) => entry.id === pending!.id)?.state).toBe("allowed");
      const record = await authorizationFor(product, sessionId, pending!.id);
      expect(record.source).toBe("user_once");
      expect(record.outcome).toBe("allowed");
      expect(record.toolCallId).toBe(pending!.toolCallId);
      // Allow once grants nothing standing: the next write must ask again.
      expect(((await product.api("/api/permission-grants")) as unknown[]).filter((grant) => (grant as { sessionId?: string }).sessionId === sessionId)).toEqual([]);
    } finally {
      await cancelRuns(product, sessionId);
      await resetMode(product, sessionId);
    }
  });

  test("E2E-M0902-02 Allow this kind admits the next request of the same kind without a card", caseId("E2E-M0902-02"), async ({ page, product, workspace }) => {
    await prepare(product, page, workspace.sessionId);
    const { sessionId } = workspace;
    try {
      await seedWorkspaceFile(product, workspace.id, sessionId, "owned-kind-a.txt");
      await seedWorkspaceFile(product, workspace.id, sessionId, "owned-kind-b.txt");
      await sendShell(product, page, "rm owned-kind-a.txt");
      const [first] = await waitForPending(product, sessionId, 1);
      await clickDecision(page, BUTTON.matching);
      await waitForRun(product, sessionId, "completed");
      const firstRecord = await authorizationFor(product, sessionId, first!.id);
      expect(firstRecord.source).toBe("user_grant");
      expect(firstRecord.permissionGrantId).toBeTruthy();
      const grants = ((await product.api("/api/permission-grants")) as Array<{ id: string; scope: string; sessionId?: string; state: string }>)
        .filter((grant) => grant.sessionId === sessionId);
      expect(grants).toHaveLength(1);
      expect(grants[0]!.scope).toBe("session");
      expect(grants[0]!.state).toBe("active");
      // The same kind of write again: no card, admitted by the standing grant.
      await sendShell(product, page, "rm owned-kind-b.txt");
      await expect(page.locator(".permission-card")).toHaveCount(0);
      await waitForRun(product, sessionId, "completed");
      await expect.poll(async () => (await authorizations(product, sessionId)).filter((record) => record.source === "existing_grant").length,
        { timeout: 15_000 }).toBeGreaterThan(0);
      const reused = (await authorizations(product, sessionId)).filter((record) => record.source === "existing_grant");
      expect(reused.every((record) => record.permissionGrantId === grants[0]!.id)).toBe(true);
      expect((await requests(product, sessionId)).filter((request) => request.state === "pending")).toEqual([]);
    } finally {
      await cancelRuns(product, sessionId);
      await revokeGrants(product, sessionId);
      await resetMode(product, sessionId);
    }
  });

  test("E2E-M0902-03 Deny ends the tool call as rejected and the conversation continues", caseId("E2E-M0902-03"), async ({ page, product, workspace }) => {
    await prepare(product, page, workspace.sessionId);
    const { sessionId } = workspace;
    try {
      await seedWorkspaceFile(product, workspace.id, sessionId, "owned-deny.txt");
      await sendShell(product, page, "rm owned-deny.txt");
      const [pending] = await waitForPending(product, sessionId, 1);
      await clickDecision(page, BUTTON.deny);
      await waitForRun(product, sessionId, "completed");
      await expect.poll(async () => (await requests(product, sessionId)).find((entry) => entry.id === pending!.id)?.state).toBe("denied");
      const record = await authorizationFor(product, sessionId, pending!.id);
      expect(record.source).toBe("user_deny");
      expect(record.outcome).toBe("denied");
      // The refused write did not happen: the file the denied `rm` named is
      // still in the workspace listing.
      const listing = (await product.api(`/api/sessions/${sessionId}/files`)) as Array<{ path?: string; name?: string }>;
      const names = listing.map((entry) => entry.path ?? entry.name ?? "");
      expect(names.some((name) => name.endsWith("owned-deny.txt"))).toBe(true);
      // The conversation is still open: a fresh turn runs and completes.
      const before = (await runs(product, sessionId)).length;
      product.protocol.toolCalls.length = 0;
      await page.locator(".composer textarea").fill("Thanks, that is all for now.");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      // Wait for the *new* run, not the already-completed one it follows.
      await expect.poll(async () => {
        const list = await runs(product, sessionId);
        return list.length > before && list.at(-1)?.status === "completed";
      }, { timeout: 45_000 }).toBe(true);
      expect((await runs(product, sessionId)).length).toBe(2);
      await expect(page.locator(".permission-card")).toHaveCount(0);
    } finally {
      await cancelRuns(product, sessionId);
      await resetMode(product, sessionId);
    }
  });

  // ─────────────────────────── STATE ───────────────────────────
  test("E2E-M0902-04 a pending card blocks the run and the decision unblocks it", caseId("E2E-M0902-04"), async ({ page, product, workspace }) => {
    await prepare(product, page, workspace.sessionId);
    const { sessionId } = workspace;
    try {
      await seedWorkspaceFile(product, workspace.id, sessionId, "owned-blocked.txt");
      await sendShell(product, page, "rm owned-blocked.txt");
      const [pending] = await waitForPending(product, sessionId, 1);
      // While the question is open the run waits and the request is pending.
      expect((await runs(product, sessionId)).at(-1)!.status).toBe("blocked");
      expect(pending!.executionId).toBe((await runs(product, sessionId)).at(-1)!.id);
      await expect(page.locator(".permission-card")).toHaveCount(1);
      await clickDecision(page, BUTTON.once);
      await waitForRun(product, sessionId, "completed");
      const after = (await requests(product, sessionId)).find((entry) => entry.id === pending!.id)!;
      expect(after.state).toBe("allowed");
      expect(after.decision).toBe("allowed");
      // The decision was recorded against its own epoch, not the one the card was raised under.
      expect(after.decisionEpochId).toBeTruthy();
      expect(after.decisionEpochId).not.toBe(pending!.decisionEpochId);
      await expect(page.locator(".permission-card")).toHaveCount(0);
    } finally {
      await cancelRuns(product, sessionId);
      await resetMode(product, sessionId);
    }
  });

  test("E2E-M0902-05 a card whose wait ran out cannot be authorized by a late decision", caseId("E2E-M0902-05"), async ({ page, product, workspace }) => {
    await prepare(product, page, workspace.sessionId);
    const { sessionId } = workspace;
    const timeoutsPath = "/api/timeout-settings";
    const installed = await product.api(timeoutsPath) as { permissionWaitTimeoutMs: number };
    try {
      // A run reads the timeout when it starts, so shorten it before the turn.
      await product.api(timeoutsPath, { ...installed, permissionWaitTimeoutMs: 1_500 }, "PUT");
      await seedWorkspaceFile(product, workspace.id, sessionId, "owned-expired.txt");
      await sendShell(product, page, "rm owned-expired.txt");
      const [pending] = await waitForPending(product, sessionId, 1);
      // Nobody answers: the question retires as expired and the run fails
      // rather than completing as if the write had happened.
      await expect.poll(async () => (await requests(product, sessionId)).find((entry) => entry.id === pending!.id)?.state,
        { timeout: 30_000 }).toBe("expired");
      await waitForRun(product, sessionId, "failed");
      // A late answer from a stale window is refused and grants nothing.
      const late = await decide(product, pending!.id, DECISION.once);
      expect(late).toContain("expired");
      expect((await requests(product, sessionId)).find((entry) => entry.id === pending!.id)!.state).toBe("expired");
      expect((await authorizations(product, sessionId)).filter((record) => record.permissionRequestId === pending!.id)).toEqual([]);
      // The refused write did not happen.
      const listing = (await product.api(`/api/sessions/${sessionId}/files`)) as Array<{ path?: string; name?: string }>;
      expect(listing.map((entry) => entry.path ?? entry.name ?? "").some((name) => name.endsWith("owned-expired.txt"))).toBe(true);
    } finally {
      await cancelRuns(product, sessionId);
      await product.api(timeoutsPath, installed, "PUT").catch(() => {});
      await resetMode(product, sessionId);
    }
  });

  test("E2E-M0902-06 a card cancelled by stopping the run cannot be authorized afterwards", caseId("E2E-M0902-06"), async ({ page, product, workspace }) => {
    await prepare(product, page, workspace.sessionId);
    const { sessionId } = workspace;
    try {
      await seedWorkspaceFile(product, workspace.id, sessionId, "owned-cancelled.txt");
      await sendShell(product, page, "rm owned-cancelled.txt");
      const [pending] = await waitForPending(product, sessionId, 1);
      await cancelRuns(product, sessionId);
      await expect.poll(async () => (await requests(product, sessionId)).find((entry) => entry.id === pending!.id)?.state).toBe("cancelled");
      // The card is no longer an open question: an answer is refused and
      // grants nothing.
      // The refusal is matched by its code, not its prose.
      const late = await decide(product, pending!.id, DECISION.once);
      expect(late).toContain("PERMISSION_ALREADY_RESOLVED");
      expect((await authorizations(product, sessionId)).filter((record) => record.permissionRequestId === pending!.id)).toEqual([]);
    } finally {
      await cancelRuns(product, sessionId);
      await resetMode(product, sessionId);
    }
  });

  // ─────────────────────────── BOUND ───────────────────────────
  test("E2E-M0902-07 an unknown decision value is refused and leaves the card pending", caseId("E2E-M0902-07"), async ({ page, product, workspace }) => {
    await prepare(product, page, workspace.sessionId);
    const { sessionId } = workspace;
    try {
      await seedWorkspaceFile(product, workspace.id, sessionId, "owned-invalid.txt");
      await sendShell(product, page, "rm owned-invalid.txt");
      const [pending] = await waitForPending(product, sessionId, 1);
      const refused = await decide(product, pending!.id, "maybe");
      expect(refused).toContain("Invalid permission decision");
      // Nothing moved: the question is still open and the run still waits.
      const after = (await requests(product, sessionId)).find((entry) => entry.id === pending!.id)!;
      expect(after.state).toBe("pending");
      expect(after.decision).toBeUndefined();
      expect((await runs(product, sessionId)).at(-1)!.status).toBe("blocked");
      expect(await authorizations(product, sessionId)).toEqual([]);
      // The card is still answerable by a real decision.
      await clickDecision(page, BUTTON.once);
      await waitForRun(product, sessionId, "completed");
    } finally {
      await cancelRuns(product, sessionId);
      await resetMode(product, sessionId);
    }
  });

  test("E2E-M0902-08 deciding a request that does not exist changes nothing", caseId("E2E-M0902-08"), async ({ page, product, workspace }) => {
    await prepare(product, page, workspace.sessionId);
    const { sessionId } = workspace;
    const before = await product.api(`/api/sessions/${sessionId}`);
    const unknown = await decide(product, "00000000-0000-4000-8000-000000000000", DECISION.once);
    expect(unknown).toContain("Permission request not found");
    const after = await product.api(`/api/sessions/${sessionId}`);
    expect(after.permissionEpochId).toBe(before.permissionEpochId);
    expect(await authorizations(product, sessionId)).toEqual([]);
    expect(await requests(product, sessionId)).toEqual([]);
    await expect(page.locator(".composer-permission")).toHaveText(LABEL.ask_for_dangerous);
  });

  test("E2E-M0902-09 a host-directory card cannot be allowed for matching requests", caseId("E2E-M0902-09"), async ({ page, product, workspace }) => {
    await prepare(product, page, workspace.sessionId);
    const { sessionId } = workspace;
    const ask = (body: { action: string; resource: string; summary: string }) =>
      product.api(`/api/sessions/${sessionId}/permission-requests`, body, "POST") as Promise<{ allowed: boolean; request?: Request }>;
    try {
      // Raised through the API: a host-directory question has no Runner on
      // this host, and the grant rule under test is the store's own.
      const raised = await ask({ action: "directory", resource: "sandbox-directory:owned", summary: "Read-only host directory for the owned run." });
      expect(raised.allowed).toBe(false);
      expect(raised.request!.state).toBe("pending");
      const refused = await decide(product, raised.request!.id, DECISION.matching);
      expect(refused).toContain("cannot be allowed for matching requests");
      // The refusal is a refusal, not an answer: the card is still open and
      // no standing grant exists for it.
      const after = (await requests(product, sessionId)).find((entry) => entry.id === raised.request!.id)!;
      expect(after.state).toBe("pending");
      expect((await authorizations(product, sessionId)).filter((record) => record.permissionRequestId === raised.request!.id)).toEqual([]);
      expect(((await product.api("/api/permission-grants")) as Array<{ sessionId?: string }>).filter((grant) => grant.sessionId === sessionId)).toEqual([]);
      // Deny is still an accepted answer for it.
      await expect(decide(product, raised.request!.id, DECISION.deny)).resolves.toBe("fulfilled");
    } finally {
      await cancelRuns(product, sessionId);
      await resetMode(product, sessionId);
    }
  });

  // ─────────────────────────── RACE ───────────────────────────
  test("E2E-M0902-10 two concurrent opposite decisions settle the card exactly once", caseId("E2E-M0902-10"), async ({ page, product, workspace }) => {
    await prepare(product, page, workspace.sessionId);
    const { sessionId } = workspace;
    try {
      await seedWorkspaceFile(product, workspace.id, sessionId, "owned-race.txt");
      await sendShell(product, page, "rm owned-race.txt");
      const [pending] = await waitForPending(product, sessionId, 1);
      // Fire both answers without waiting for the first: a double tap or two
      // windows on one session looks like this.
      const outcomes = await Promise.all([
        decide(product, pending!.id, DECISION.once),
        decide(product, pending!.id, DECISION.deny),
      ]);
      expect(outcomes.filter((outcome) => outcome === "fulfilled")).toHaveLength(1);
      expect(outcomes.find((outcome) => outcome !== "fulfilled")).toContain("PERMISSION_ALREADY_RESOLVED");
      // The card has one terminal state, whichever answer landed first, and
      // exactly one record that agrees with it.
      const settled = (await requests(product, sessionId)).find((entry) => entry.id === pending!.id)!;
      expect(["allowed", "denied"]).toContain(settled.state);
      const records = (await authorizations(product, sessionId)).filter((record) => record.permissionRequestId === pending!.id);
      await expect.poll(async () => (await authorizations(product, sessionId)).filter((record) => record.permissionRequestId === pending!.id).length,
        { timeout: 15_000 }).toBe(1);
      expect(records[0]!.outcome).toBe(settled.state === "allowed" ? "allowed" : "denied");
      expect(records[0]!.source).toBe(settled.state === "allowed" ? "user_once" : "user_deny");
    } finally {
      await cancelRuns(product, sessionId);
      await resetMode(product, sessionId);
    }
  });

  test("E2E-M0902-11 a late decision after the card is settled is refused and rewrites nothing", caseId("E2E-M0902-11"), async ({ page, product, workspace }) => {
    await prepare(product, page, workspace.sessionId);
    const { sessionId } = workspace;
    try {
      await seedWorkspaceFile(product, workspace.id, sessionId, "owned-late.txt");
      await sendShell(product, page, "rm owned-late.txt");
      const [pending] = await waitForPending(product, sessionId, 1);
      await clickDecision(page, BUTTON.once);
      await waitForRun(product, sessionId, "completed");
      const first = await authorizationFor(product, sessionId, pending!.id);
      // The opposite answer arrives late from a stale window.
      const late = await decide(product, pending!.id, DECISION.deny);
      expect(late).toContain("PERMISSION_ALREADY_RESOLVED");
      const after = (await requests(product, sessionId)).find((entry) => entry.id === pending!.id)!;
      expect(after.state).toBe("allowed");
      expect(after.decision).toBe("allowed");
      const records = (await authorizations(product, sessionId)).filter((record) => record.permissionRequestId === pending!.id);
      expect(records).toHaveLength(1);
      expect(records[0]!.id).toBe(first.id);
      expect(records[0]!.outcome).toBe("allowed");
      // And the run's result is not rewritten by the late answer.
      expect((await runs(product, sessionId)).at(-1)!.status).toBe("completed");
    } finally {
      await cancelRuns(product, sessionId);
      await resetMode(product, sessionId);
    }
  });

  // ─────────────────────────── FAULT ───────────────────────────
  test("E2E-M0902-12 a decision the API does not receive leaves the card pending and a retry succeeds", caseId("E2E-M0902-12"), async ({ page, product, workspace }) => {
    await prepare(product, page, workspace.sessionId);
    const { sessionId } = workspace;
    const decisionUrl = `**/api/permission-requests/*/decision`;
    try {
      await seedWorkspaceFile(product, workspace.id, sessionId, "owned-transport.txt");
      await sendShell(product, page, "rm owned-transport.txt");
      const [pending] = await waitForPending(product, sessionId, 1);
      // Drop the first answer on the wire.
      let dropped = 0;
      await page.route(decisionUrl, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        dropped += 1;
        await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Internal server error" }) });
      });
      await clickDecision(page, BUTTON.once);
      await expect.poll(() => dropped, { timeout: 10_000 }).toBe(1);
      // The card is still an open question and nothing records an approval.
      await expect(page.locator(".permission-card")).toHaveCount(1);
      const after = (await requests(product, sessionId)).find((entry) => entry.id === pending!.id)!;
      expect(after.state).toBe("pending");
      expect((await authorizations(product, sessionId)).filter((record) => record.permissionRequestId === pending!.id)).toEqual([]);
      expect((await runs(product, sessionId)).at(-1)!.status).toBe("blocked");
      // Once the transport recovers the same answer goes through.
      await page.unroute(decisionUrl);
      await clickDecision(page, BUTTON.once);
      await waitForRun(product, sessionId, "completed");
      expect((await requests(product, sessionId)).find((entry) => entry.id === pending!.id)!.state).toBe("allowed");
    } finally {
      await cancelRuns(product, sessionId);
      await resetMode(product, sessionId);
    }
  });

  // ─────────────────────────── AUTH ───────────────────────────
  test("E2E-M0902-13 a matching grant stays bound to the session that was asked", caseId("E2E-M0902-13"), async ({ page, product, workspace }) => {
    await prepare(product, page, workspace.sessionId);
    const { sessionId } = workspace;
    // A second Session under the same Project: a grant is the answering
    // Session's own state, so the sibling must not inherit it.
    const sibling = await product.api(`/api/projects/${workspace.id}/sessions`, { title: "M09-02 sibling" }, "POST") as { id: string };
    const siblingPath = `/api/sessions/${sibling.id}`;
    await product.api(siblingPath, { approvalMode: MODES.ask }, "PATCH");
    const siblingAsk = (body: { action: string; resource: string; summary: string }) =>
      product.api(`/api/sessions/${sibling.id}/permission-requests`, body, "POST") as Promise<{ allowed: boolean; request?: Request }>;
    try {
      await seedWorkspaceFile(product, workspace.id, sessionId, "owned-bound.txt");
      await sendShell(product, page, "rm owned-bound.txt");
      const [pending] = await waitForPending(product, sessionId, 1);
      await clickDecision(page, BUTTON.matching);
      await waitForRun(product, sessionId, "completed");
      const grants = ((await product.api("/api/permission-grants")) as Array<{ id: string; scope: string; sessionId?: string; state: string }>)
        .filter((grant) => grant.sessionId === sessionId);
      expect(grants).toHaveLength(1);
      // The sibling asks for the same kind of action: it gets a card, because
      // the grant names the other Session.
      const siblingRaised = await siblingAsk({ action: "code", resource: "workspace-code", summary: "Run a shell script in the Session workspace" });
      expect(siblingRaised.allowed).toBe(false);
      expect(siblingRaised.request!.state).toBe("pending");
      expect(siblingRaised.request!.sessionId).toBe(sibling.id);
      // And the owning Session is still admitted without a card.
      const owned = await product.api(`/api/sessions/${sessionId}/permission-requests`, { action: "code", resource: "workspace-code", summary: "Run a shell script in the Session workspace" }, "POST") as { allowed: boolean; authorization?: Authorization };
      expect(owned.allowed).toBe(true);
      expect(owned.authorization!.source).toBe("existing_grant");
      expect(owned.authorization!.sessionId).toBe(sessionId);
      expect(owned.authorization!.permissionGrantId).toBe(grants[0]!.id);
      await expect(decide(product, siblingRaised.request!.id, DECISION.deny)).resolves.toBe("fulfilled");
      expect(pending!.sessionId).toBe(sessionId);
    } finally {
      await cancelRuns(product, sessionId);
      await revokeGrants(product, sessionId);
      await resetMode(product, sessionId);
      await product.api(siblingPath, { approvalMode: MODES.ask }, "PATCH").catch(() => {});
    }
  });

  test("E2E-M0902-14 a revoked matching grant no longer admits the next request", caseId("E2E-M0902-14"), async ({ page, product, workspace }) => {
    await prepare(product, page, workspace.sessionId);
    const { sessionId } = workspace;
    const epochPath = `/api/sessions/${sessionId}/permission-epoch`;
    try {
      await seedWorkspaceFile(product, workspace.id, sessionId, "owned-revoke-a.txt");
      await seedWorkspaceFile(product, workspace.id, sessionId, "owned-revoke-b.txt");
      await sendShell(product, page, "rm owned-revoke-a.txt");
      await waitForPending(product, sessionId, 1);
      await clickDecision(page, BUTTON.matching);
      await waitForRun(product, sessionId, "completed");
      const grant = ((await product.api("/api/permission-grants")) as Array<{ id: string; sessionId?: string; state: string }>)
        .find((entry) => entry.sessionId === sessionId && entry.state === "active")!;
      const epochBefore = await product.api(epochPath) as { id: string };
      // Revoke it.
      const revoked = await product.api(`/api/permission-grants/${grant.id}`, {}, "DELETE") as { id: string; state: string };
      expect(revoked.state).toBe("revoked");
      // Revoking is an epoch boundary of its own.
      const epochAfter = await product.api(epochPath) as { id: string; reason: string };
      expect(epochAfter.id).not.toBe(epochBefore.id);
      expect(epochAfter.reason).toBe("Permission grant revoked");
      // The same kind of write asks again.
      await sendShell(product, page, "rm owned-revoke-b.txt");
      await waitForPending(product, sessionId, 1);
      await expect(page.locator(".permission-card")).toHaveCount(1);
      expect((await authorizations(product, sessionId)).filter((record) => record.permissionGrantId === grant.id && record.source === "existing_grant")).toEqual([]);
      // Revoking twice is harmless.
      const again = await product.api(`/api/permission-grants/${grant.id}`, {}, "DELETE") as { state: string };
      expect(again.state).toBe("revoked");
    } finally {
      await cancelRuns(product, sessionId);
      await revokeGrants(product, sessionId);
      await resetMode(product, sessionId);
    }
  });

  // ─────────────────────────── DATA ───────────────────────────
  test("E2E-M0902-15 an authorization record carries the action, resource, session and epoch of its card", caseId("E2E-M0902-15"), async ({ page, product, workspace }) => {
    await prepare(product, page, workspace.sessionId);
    const { sessionId } = workspace;
    try {
      await seedWorkspaceFile(product, workspace.id, sessionId, "owned-record.txt");
      await sendShell(product, page, "rm owned-record.txt");
      const [pending] = await waitForPending(product, sessionId, 1);
      const sessionBefore = await product.api(`/api/sessions/${sessionId}`) as { projectId: string };
      await clickDecision(page, BUTTON.once);
      await waitForRun(product, sessionId, "completed");
      const record = await authorizationFor(product, sessionId, pending!.id);
      expect(record.action).toBe("code");
      expect(record.resource).toBe(pending!.resource);
      expect(record.sessionId).toBe(sessionId);
      expect(record.toolCallId).toBe(pending!.toolCallId);
      expect(record.permissionRequestId).toBe(pending!.id);
      expect(record.approvalMode).toBe(MODES.ask);
      // The decision opened its own epoch; the record is bound to it.
      const epoch = await product.api(`/api/sessions/${sessionId}/permission-epoch`) as { id: string; sessionId: string };
      expect(record.permissionEpochId).toBe(epoch.id);
      expect(epoch.sessionId).toBe(sessionId);
      expect(record.outcome).toBe("allowed");
      expect(sessionBefore.projectId).toBe(workspace.id);
    } finally {
      await cancelRuns(product, sessionId);
      await resetMode(product, sessionId);
    }
  });

  test("E2E-M0902-16 a revocation survives an API restart and the grant stays unusable", caseId("E2E-M0902-16"), async ({ page, product, workspace }) => {
    await prepare(product, page, workspace.sessionId);
    const { sessionId } = workspace;
    const epochPath = `/api/sessions/${sessionId}/permission-epoch`;
    try {
      await seedWorkspaceFile(product, workspace.id, sessionId, "owned-persist-a.txt");
      await seedWorkspaceFile(product, workspace.id, sessionId, "owned-persist-b.txt");
      await sendShell(product, page, "rm owned-persist-a.txt");
      await waitForPending(product, sessionId, 1);
      await clickDecision(page, BUTTON.matching);
      await waitForRun(product, sessionId, "completed");
      const grant = ((await product.api("/api/permission-grants")) as Array<{ id: string; sessionId?: string; state: string }>)
        .find((entry) => entry.sessionId === sessionId && entry.state === "active")!;
      await product.api(`/api/permission-grants/${grant.id}`, {}, "DELETE");
      const epochRevoked = await product.api(epochPath) as { id: string; reason: string };
      // The process that served the revocation is gone; the next one reads
      // the same Store. The listing only returns active grants, so the grant
      // being absent from it is the persisted revocation.
      await product.restartApi();
      const grantsAfter = (await product.api("/api/permission-grants")) as Array<{ id: string }>;
      expect(grantsAfter.some((entry) => entry.id === grant.id)).toBe(false);
      const epochAfter = await product.api(epochPath) as { id: string; reason: string };
      expect(epochAfter.id).toBe(epochRevoked.id);
      expect(epochAfter.reason).toBe("Permission grant revoked");
      // The revoked grant admits nothing.
      await sendShell(product, page, "rm owned-persist-b.txt");
      await waitForPending(product, sessionId, 1);
      await expect(page.locator(".permission-card")).toHaveCount(1);
      expect((await authorizations(product, sessionId)).filter((record) => record.permissionGrantId === grant.id && record.source === "existing_grant")).toEqual([]);
    } finally {
      await cancelRuns(product, sessionId);
      await revokeGrants(product, sessionId);
      await resetMode(product, sessionId);
    }
  });
});
