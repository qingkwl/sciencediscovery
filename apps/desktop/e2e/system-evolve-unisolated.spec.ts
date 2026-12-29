/**
 * E2E-META
 * Purpose: Verify Windows local no-isolation execution and per-run confirmation through the Desktop product flow.
 * Steps:
 *   1. Verify that the desktop runs candidate code without isolation only after the installation-level switch and a per-run confirmation both hold, that cancelling leaves nothing started, and that one confirmation never becomes a standing permission.
 * Environment: Desktop Chromium, the real product API with the native executor, a loopback model fixture, and an owned loopback Evolve sidecar stub. The installation-level switch is injected with SCIENCE_AGENT_EVOLVE_UNISOLATED=1, which answers `direct` on macOS under the same contract Windows hard-sets.
 * Type: mocked
 * LLM: Deterministic local model responses when a test sends a turn.
 * WebSearch: None.
 * PaperSources: None.
 * MCP: None.
 * OtherExternal: The owned Evolve sidecar stub on loopback answers readiness, the discrimination probe and the run stream. No candidate is ever executed.
 * Credentials: Generated test credentials only.
 * CostSideEffects: Uses test-owned loopback services, app state and temporary files.
 */

import { test, expect } from "./owned-evolve.fixture.js";

const TITLE = "Owned unisolated confirm";
const UNCONFIRMED = "the user has not confirmed that for this search";
const FIX = "/evolve-design --allow-direct";

/** A proposal that executes candidates, so the isolation gate applies to it.
 * Everything is inline text: no Workspace snapshot is needed for the gate. */
const PROPOSAL = {
  mode: "custom_script", statement: "Bring the error down", howScored: "Owned evaluator score; higher is better.",
  expansions: 12, workers: 2, startingPointText: "def f(x):\n    return x\n",
  evaluatorSource: "import os\nshards = os.environ['SCIENCE_AGENT_SHARDS']\nresult = os.environ['SCIENCE_AGENT_RESULT']\nopen(result, 'w').write('1.0')\n",
  split: { gateShards: 8, rolloutShards: 4, seed: 0, shardRows: 20, testShards: 2, trainRows: null },
  allowUnisolated: true,
};

type ToolReceipt = { name: string; content: string };

/** Bring the owned session under the composer, by its sidebar title. */
async function openSession(page: import("@playwright/test").Page, product: import("./system-fixture.js").Product, sessionId: string) {
  // The model fixture's tool queue is shared by the worker. A call an earlier
  // test queued but never spent would otherwise be spent by this test's first turn.
  product.protocol.toolCalls.length = 0;
  await product.api(`/api/sessions/${sessionId}`, { title: TITLE }, "PATCH");
  await page.reload();
  await page.locator(".side-session").filter({ hasText: TITLE }).click();
  await expect(page.locator(".side-row.is-active .side-session-name")).toHaveText(TITLE);
}

/** Queue one `create_evolve_run` call for the next model turn. */
function propose(product: import("./system-fixture.js").Product) {
  product.protocol.toolCalls.push({ name: "create_evolve_run", arguments: PROPOSAL });
}

/** Send a plain (non-command) turn that makes the queued tool call. */
async function sendPlain(page: import("@playwright/test").Page, product: import("./system-fixture.js").Product, sessionId: string, count = 1) {
  await page.locator(".composer textarea").fill("Start the owned search");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await turnDone(product, sessionId, count);
}

/** Send a turn straight through the messages API. The create dialog is the
 * client's own gate; this is how a turn reaches the backend without it, which is
 * what the backend gate has to hold against on its own. */
async function sendThroughApi(product: import("./system-fixture.js").Product, sessionId: string, content: string, count = 1) {
  const response = await fetch(product.origin + `/api/sessions/${sessionId}/messages`, { method: "POST",
    headers: { authorization: `Bearer ${product.token}`, "content-type": "application/json" }, body: JSON.stringify({ content }) });
  expect(response.ok).toBe(true); await response.text();
  await turnDone(product, sessionId, count);
}

/** Resolve once the owned session has `count` runs and all of them finished.
 * The list is read whole because a run that has just been created can be
 * returned ahead of an older one; "the newest one is done" would then pass
 * while the turn under test is still running. */
async function turnDone(product: import("./system-fixture.js").Product, sessionId: string, count = 1) {
  await expect.poll(async () => {
    const runs = await product.api(`/api/sessions/${sessionId}/runs`) as Array<{ status: string }>;
    return runs.length === count && runs.every((run) => run.status === "completed");
  }, { timeout: 45_000 }).toBe(true);
}

/** The tool results of the owned session's latest assistant message. */
async function receipts(product: import("./system-fixture.js").Product, sessionId: string): Promise<ToolReceipt[]> {
  const session = await product.api(`/api/sessions/${sessionId}`);
  const messages = session.messages as Array<{ modelContext?: Array<{ role: string; name?: string; content?: string }> }>;
  return (messages.at(-1)?.modelContext ?? []).filter((entry) => entry.role === "tool")
    .map((entry) => ({ name: entry.name ?? "", content: entry.content ?? "" }));
}

/** Send a `/evolve-design` command the way a user does on a direct host: the
 * composer opens the create dialog, "Fill input" asks the no-isolation question,
 * the answer is given, and the filled command is then sent. Pass `false` to
 * answer the question with Cancel instead. */
async function confirmThroughDialog(page: import("@playwright/test").Page, command: string, allow = true) {
  await page.locator(".composer textarea").fill(command);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New evolution run" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Fill input" }).click();
  const alert = page.getByRole("alertdialog");
  await expect(alert).toBeVisible();
  await alert.getByRole("button", { name: allow ? "Continue anyway" : "Cancel" }).click();
  await expect(alert).toHaveCount(0);
  await page.getByRole("button", { name: "Send", exact: true }).click();
}

/** The owned session's Evolve searches. */
async function searches(product: import("./system-fixture.js").Product, sessionId: string) {
  return (await product.api(`/api/evolve/runs?sessionId=${sessionId}`)) as Array<{ id: string; status: string; goal: { allowUnisolated?: boolean } }>;
}

test("E2E-M0903-01 an unconfirmed search on a direct host is refused and starts nothing", { tag: ["@category:st", "@status:reviewed", "@isolation:global", "@os:macos", "@arch:arm64", "@model:mock", "@mocked"], annotation: [{ type: "case", description: "E2E-M0903-01" }] }, async ({ page, product, workspace, evolveStub }) => {
  // NOTE: C3. The host answers `direct` (C2) and the model sets `allowUnisolated`
  // itself; neither is the user's answer, so pre-flight refuses the search.
  await openSession(page, product, workspace.sessionId);
  propose(product);
  await sendPlain(page, product, workspace.sessionId);
  const result = await receipts(product, workspace.sessionId);
  expect(result.some((entry) => entry.name === "create_evolve_run" && entry.content.includes(UNCONFIRMED) && entry.content.includes(FIX))).toBe(true);
  // C9: the refusal happens before the probe, so nothing was spent or started.
  expect(await searches(product, workspace.sessionId)).toHaveLength(0);
  expect(evolveStub.probes).toHaveLength(0);
  expect(evolveStub.starts).toHaveLength(0);
});

test("E2E-M0903-02 a confirmed search on a direct host passes the isolation gate and starts", { tag: ["@category:st", "@status:reviewed", "@isolation:global", "@os:macos", "@arch:arm64", "@model:mock", "@mocked"], annotation: [{ type: "case", description: "E2E-M0903-02" }] }, async ({ page, product, workspace, evolveStub }) => {
  // NOTE: C5. The command carried `--allow-direct`, so the same model argument
  // is now accepted and the search goes through the probe to the sidecar.
  await openSession(page, product, workspace.sessionId);
  propose(product);
  await confirmThroughDialog(page, "/evolve-design --allow-direct Raise the owned score");
  await turnDone(product, workspace.sessionId);
  const result = await receipts(product, workspace.sessionId);
  expect(result.some((entry) => entry.name === "create_evolve_run" && entry.content.startsWith("Search created:"))).toBe(true);
  expect(result.some((entry) => entry.content.includes(UNCONFIRMED))).toBe(false);
  expect(evolveStub.probes).toHaveLength(1);
  expect(evolveStub.starts).toHaveLength(1);
});

test("E2E-M0903-03 cancelling the confirmation leaves nothing to send", { tag: ["@category:st", "@status:reviewed", "@isolation:global", "@os:macos", "@arch:arm64", "@model:mock", "@mocked"], annotation: [{ type: "case", description: "E2E-M0903-03" }] }, async ({ page, product, workspace, evolveStub }) => {
  // NOTE: EvolveCreateDialog.tsx:465-503. Cancel is one of the four ways to
  // answer the no-isolation question with "no". The command then stays without
  // `--allow-direct` and the composer has nothing to send, so the turn that
  // would have created the search never starts. This is "cancel does not
  // execute" at the client, before the backend gate is even reached.
  await openSession(page, product, workspace.sessionId);
  const before = ((await product.api(`/api/sessions/${workspace.sessionId}`)).messages as unknown[]).length;
  propose(product);
  await page.locator(".composer textarea").fill("/evolve-design Raise the owned score");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New evolution run" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Fill input" }).click();
  const alert = page.getByRole("alertdialog");
  await expect(alert).toBeVisible();
  await alert.getByRole("button", { name: "Cancel" }).click();
  await expect(alert).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await page.waitForTimeout(1500);
  expect(((await product.api(`/api/sessions/${workspace.sessionId}`)).messages as unknown[]).length).toBe(before);
  expect(await searches(product, workspace.sessionId)).toHaveLength(0);
  expect(evolveStub.probes).toHaveLength(0);
  expect(evolveStub.starts).toHaveLength(0);
});

test("E2E-M0903-04 the installation-level switch answers a direct sandbox", { tag: ["@category:st", "@status:reviewed", "@isolation:global", "@os:macos", "@arch:arm64", "@model:mock", "@mocked"], annotation: [{ type: "case", description: "E2E-M0903-04" }] }, async ({ product }) => {
  // NOTE: C1/C2/C12. The first door: with the switch on, the status the dialog
  // reads before drawing itself reports `direct`. On Windows the desktop sets
  // the switch itself (bootstrap.ts:238); here it is injected.
  const status = await product.api("/api/evolve/status") as { state: string; sandbox: string };
  expect(status.state).toBe("ready");
  expect(status.sandbox).toBe("direct");
});

test("E2E-M0903-05 one confirmation does not carry over to the next design", { tag: ["@category:st", "@status:reviewed", "@isolation:global", "@os:macos", "@arch:arm64", "@model:mock", "@mocked"], annotation: [{ type: "case", description: "E2E-M0903-05" }] }, async ({ page, product, workspace, evolveStub }) => {
  // NOTE: C6. Only the latest `/evolve-design` command counts. The first search
  // was confirmed and started; the second design is a plain command sent past
  // the client dialog, so it carries no flag. It inherits nothing from the
  // earlier yes and is refused as if the first had never happened. This is "one
  // confirmation never becomes a standing permission" on the backend.
  await openSession(page, product, workspace.sessionId);
  propose(product);
  await confirmThroughDialog(page, "/evolve-design --allow-direct Raise the owned score");
  await turnDone(product, workspace.sessionId);
  expect(evolveStub.starts).toHaveLength(1);
  propose(product);
  await sendThroughApi(product, workspace.sessionId, "/evolve-design Raise the owned score again", 2);
  const result = await receipts(product, workspace.sessionId);
  expect(result.some((entry) => entry.content.includes(UNCONFIRMED))).toBe(true);
  expect(await searches(product, workspace.sessionId)).toHaveLength(1);
  expect(evolveStub.starts).toHaveLength(1);
});

test("E2E-M0903-06 a plain turn does not move the confirmation anchor", { tag: ["@category:st", "@status:reviewed", "@isolation:global", "@os:macos", "@arch:arm64", "@model:mock", "@mocked"], annotation: [{ type: "case", description: "E2E-M0903-06" }] }, async ({ page, product, workspace, evolveStub }) => {
  // NOTE: C5/C6 (packages/evolve/src/command.ts:64-71). The anchor is the latest
  // command, and a plain message is not a command: it does not move the anchor
  // in either direction. So a plain turn that follows a confirmed design still
  // reads as that design, and the search it creates is the confirmed one. The
  // protection against an unconfirmed search is case 05's new plain command,
  // not the absence of a command.
  await openSession(page, product, workspace.sessionId);
  propose(product);
  await confirmThroughDialog(page, "/evolve-design --allow-direct Raise the owned score");
  await turnDone(product, workspace.sessionId);
  expect(await searches(product, workspace.sessionId)).toHaveLength(1);
  const first = (await searches(product, workspace.sessionId))[0]!.id;
  propose(product);
  await sendPlain(page, product, workspace.sessionId, 2);
  const result = await receipts(product, workspace.sessionId);
  expect(result.some((entry) => entry.content.includes(UNCONFIRMED))).toBe(false);
  // One search owns a session's budget: the second create is refused for that
  // reason while the first is still live, and the refusal names stop_evolve_run.
  expect(result.some((entry) => entry.content.includes("already has a search running") || entry.content.startsWith("Search created:"))).toBe(true);
  expect(evolveStub.starts.length).toBeGreaterThanOrEqual(1);
  expect((await searches(product, workspace.sessionId)).some((run) => run.id === first)).toBe(true);
});

test("E2E-M0903-07 a flag mentioned in the goal text does not confirm the search", { tag: ["@category:st", "@status:reviewed", "@isolation:global", "@os:macos", "@arch:arm64", "@model:mock", "@mocked"], annotation: [{ type: "case", description: "E2E-M0903-07" }] }, async ({ page, product, workspace, evolveStub }) => {
  // NOTE: C7. Only the command's leading run of flags is read (packages/evolve/
  // src/command.ts:32-54). A `--allow-direct` written after the goal is text
  // the user typed, not an answer given on the warning, and leaves the search
  // unconfirmed. Sent past the client dialog so the text reaches the backend
  // exactly as written.
  await openSession(page, product, workspace.sessionId);
  propose(product);
  await sendThroughApi(product, workspace.sessionId, "/evolve-design Raise the owned score --allow-direct");
  const result = await receipts(product, workspace.sessionId);
  expect(result.some((entry) => entry.content.includes(UNCONFIRMED))).toBe(true);
  expect(await searches(product, workspace.sessionId)).toHaveLength(0);
  expect(evolveStub.starts).toHaveLength(0);
});

test("E2E-M0903-08 a judged scorecard does not need the no-isolation confirmation", { tag: ["@category:st", "@status:reviewed", "@isolation:global", "@os:macos", "@arch:arm64", "@model:mock", "@mocked"], annotation: [{ type: "case", description: "E2E-M0903-08" }] }, async ({ page, product, workspace, evolveStub }) => {
  // NOTE: C4. A judged scorecard executes nothing: the candidate is text and a
  // model reads it. The isolation gate is for code that runs, so this design is
  // not refused as unconfirmed even though the host is `direct` and no command
  // confirmed anything. Its own gate (the rubric) is what refuses it here.
  await openSession(page, product, workspace.sessionId);
  product.protocol.toolCalls.push({ name: "create_evolve_run", arguments: {
    mode: "llm_judge", statement: "Bring the error down", howScored: "Owned judge score; higher is better.",
    expansions: 12, workers: 2, startingPointText: "def f(x):\n    return x\n", rubric: "Owned rubric: reward a correct return value.",
    split: { gateShards: 4, rolloutShards: 4, seed: 0, shardRows: 20, testShards: 2, trainRows: null },
  } });
  await sendPlain(page, product, workspace.sessionId);
  const result = await receipts(product, workspace.sessionId);
  expect(result.some((entry) => entry.content.includes(UNCONFIRMED))).toBe(false);
  expect(result.some((entry) => entry.content.startsWith("Search created:"))).toBe(true);
  expect(await searches(product, workspace.sessionId)).toHaveLength(1);
});

test("E2E-M0903-09 the flag counts only in the command's leading run", { tag: ["@category:st", "@status:reviewed", "@isolation:global", "@os:macos", "@arch:arm64", "@model:mock", "@mocked"], annotation: [{ type: "case", description: "E2E-M0903-09" }] }, async ({ page, product, workspace, evolveStub }) => {
  // NOTE: C7. `--allow-direct` among the leading flags, in any order with the
  // other flags, is the confirmation; the same words after a line break that
  // ends the flag run are not. Both are sent past the client dialog.
  await openSession(page, product, workspace.sessionId);
  propose(product);
  await sendThroughApi(product, workspace.sessionId, "/evolve-design --algorithm puct --allow-direct Raise the owned score");
  let result = await receipts(product, workspace.sessionId);
  expect(result.some((entry) => entry.content.startsWith("Search created:"))).toBe(true);
  expect(evolveStub.starts).toHaveLength(1);
  propose(product);
  await sendThroughApi(product, workspace.sessionId, "/evolve-design Raise the owned score\n--allow-direct", 2);
  result = await receipts(product, workspace.sessionId);
  expect(result.some((entry) => entry.content.includes(UNCONFIRMED))).toBe(true);
  expect(await searches(product, workspace.sessionId)).toHaveLength(1);
  expect(evolveStub.starts).toHaveLength(1);
});

test("E2E-M0903-10 a command that arrives after the create does not confirm it", { tag: ["@category:st", "@status:reviewed", "@isolation:global", "@os:macos", "@arch:arm64", "@model:mock", "@mocked"], annotation: [{ type: "case", description: "E2E-M0903-10" }] }, async ({ page, product, workspace, evolveStub }) => {
  // NOTE: C5. The confirmation is read when the create arrives, from the
  // messages already in the session. A confirmed command sent afterwards
  // belongs to the next design and does not reach back.
  await openSession(page, product, workspace.sessionId);
  propose(product);
  await sendPlain(page, product, workspace.sessionId);
  expect((await receipts(product, workspace.sessionId)).some((entry) => entry.content.includes(UNCONFIRMED))).toBe(true);
  propose(product);
  await sendThroughApi(product, workspace.sessionId, "/evolve-design --allow-direct Raise the owned score", 2);
  expect(await searches(product, workspace.sessionId)).toHaveLength(1);
  expect(evolveStub.starts).toHaveLength(1);
});

test("E2E-M0903-11 each confirmed design is confirmed on its own", { tag: ["@category:st", "@status:reviewed", "@isolation:global", "@os:macos", "@arch:arm64", "@model:mock", "@mocked"], annotation: [{ type: "case", description: "E2E-M0903-11" }] }, async ({ page, product, workspace, evolveStub }) => {
  // NOTE: C5/C6. Two designs, each with its own `--allow-direct`, each pass the
  // gate; neither borrows from the other, and the second is not refused as
  // unconfirmed. One search owns a session, so the first is stopped by its own
  // clean terminal event before the second is created.
  await openSession(page, product, workspace.sessionId);
  propose(product);
  await sendThroughApi(product, workspace.sessionId, "/evolve-design --allow-direct Raise the owned score");
  propose(product);
  await sendThroughApi(product, workspace.sessionId, "/evolve-design --allow-direct Raise the owned score again", 2);
  const result = await receipts(product, workspace.sessionId);
  expect(result.some((entry) => entry.content.includes(UNCONFIRMED))).toBe(false);
  expect(result.some((entry) => entry.content.startsWith("Search created:"))).toBe(true);
  expect(await searches(product, workspace.sessionId)).toHaveLength(2);
  expect(evolveStub.starts).toHaveLength(2);
});

test("E2E-M0903-12 a confirmed search that the sidecar refuses is not reported as unconfirmed", { tag: ["@category:st", "@status:reviewed", "@isolation:global", "@os:macos", "@arch:arm64", "@model:mock", "@mocked"], annotation: [{ type: "case", description: "E2E-M0903-12" }] }, async ({ page, product, workspace, evolveStub }) => {
  // NOTE: C9. The isolation gate is checked before the probe. With the search
  // confirmed the gate passes and the refusal that comes back is the probe's
  // own; it must not be mistaken for, or worded as, a missing confirmation.
  evolveStub.probeStatus = 503;
  await openSession(page, product, workspace.sessionId);
  propose(product);
  await sendThroughApi(product, workspace.sessionId, "/evolve-design --allow-direct Raise the owned score");
  const result = await receipts(product, workspace.sessionId);
  expect(evolveStub.probes).toHaveLength(1);
  expect(result.some((entry) => entry.content.includes(UNCONFIRMED))).toBe(false);
  expect(result.some((entry) => entry.content.includes("could not be taken"))).toBe(true);
  expect(await searches(product, workspace.sessionId)).toHaveLength(0);
  expect(evolveStub.starts).toHaveLength(0);
});

test("E2E-M0903-13 the model's own word is not the user's confirmation", { tag: ["@category:st", "@status:reviewed", "@isolation:global", "@os:macos", "@arch:arm64", "@model:mock", "@mocked"], annotation: [{ type: "case", description: "E2E-M0903-13" }] }, async ({ page, product, workspace, evolveStub }) => {
  // NOTE: C5/C8. `allowUnisolated` is a tool argument, and a tool argument is
  // the model's word: a goal, a dataset row or a mistake could set it. With no
  // command in the session that answered the warning, it is dropped before the
  // goal is assembled, so nothing records an unconfirmed search as confirmed.
  await openSession(page, product, workspace.sessionId);
  expect(PROPOSAL.allowUnisolated).toBe(true);
  propose(product);
  await sendPlain(page, product, workspace.sessionId);
  expect((await receipts(product, workspace.sessionId)).some((entry) => entry.content.includes(UNCONFIRMED))).toBe(true);
  expect(await searches(product, workspace.sessionId)).toHaveLength(0);
  expect(evolveStub.probes).toHaveLength(0);
});

test("E2E-M0903-14 the direct answer comes from the switch and not from readiness", { tag: ["@category:st", "@status:reviewed", "@isolation:global", "@os:macos", "@arch:arm64", "@model:mock", "@mocked"], annotation: [{ type: "case", description: "E2E-M0903-14" }] }, async ({ product }) => {
  // NOTE: C2/C11/C12. `sandbox` and `state` are two separate answers: the
  // backend is decided by the installation switch and reported whether or not
  // Evolve is ready, while the Evolve tools exist only when it is ready
  // (platform.ts:504). The ready half is what this fixture can produce; the
  // not-ready half is covered by the unit tests of `evolveRuntimeFactory`.
  const status = await product.api("/api/evolve/status") as { state: string; sandbox: string; canInitialize: boolean };
  expect(status.sandbox).toBe("direct");
  expect(status.state).toBe("ready");
  expect(status.canInitialize).toBe(false);
});

test("E2E-M0903-15 a confirmed search records the confirmation on its goal and sends direct down", { tag: ["@category:st", "@status:reviewed", "@isolation:global", "@os:macos", "@arch:arm64", "@model:mock", "@mocked"], annotation: [{ type: "case", description: "E2E-M0903-15" }] }, async ({ page, product, workspace, evolveStub }) => {
  // NOTE: C8. Three things had to agree before the goal says `allowUnisolated`:
  // the host has no sandbox, the proposal asked, and the user's command
  // approved. The sidecar is then told `direct` in the capability it is handed.
  await openSession(page, product, workspace.sessionId);
  propose(product);
  await sendThroughApi(product, workspace.sessionId, "/evolve-design --allow-direct Raise the owned score");
  const runs = await searches(product, workspace.sessionId);
  expect(runs).toHaveLength(1);
  expect(runs[0]!.goal.allowUnisolated).toBe(true);
  expect(evolveStub.starts).toHaveLength(1);
  expect(evolveStub.starts[0]!.sandbox).toEqual({ backend: "direct", bwrap_path: "bwrap", disable_userns: false, proc_mode: "proc" });
});

test("E2E-M0903-16 a refused search leaves no run and no created event", { tag: ["@category:st", "@status:reviewed", "@isolation:global", "@os:macos", "@arch:arm64", "@model:mock", "@mocked"], annotation: [{ type: "case", description: "E2E-M0903-16" }] }, async ({ page, product, workspace, evolveStub }) => {
  // NOTE: C3/C9. The refusal is an answer inside the turn, not a run: no search
  // exists afterwards, the turn emits no `evolve_run.created`, and nothing
  // reached the sidecar.
  await openSession(page, product, workspace.sessionId);
  propose(product);
  await sendPlain(page, product, workspace.sessionId);
  expect(await searches(product, workspace.sessionId)).toHaveLength(0);
  const runs = await product.api(`/api/sessions/${workspace.sessionId}/runs`) as Array<{ id: string }>;
  const events = await product.api(`/api/sessions/${workspace.sessionId}/runs/${runs.at(-1)!.id}/events`) as Array<{ event: { type: string } }>;
  expect(events.some((entry) => entry.event.type === "evolve_run.created")).toBe(false);
  expect(evolveStub.probes).toHaveLength(0);
  expect(evolveStub.starts).toHaveLength(0);
});
