/**
 * E2E-META
 * Purpose: Verify that a rejected approval-mode switch does not tear down the Session's persistent kernel.
 * Steps:
 *   1. Send an approval mode the product does not accept and read the response, the stored mode and what the Runner received.
 * Environment: Desktop Chromium, the real product API with the native executor, a loopback model fixture, and an owned loopback Runner stub. The API forwards kernel teardown calls to the stub, which records every body it receives. No kernel is started or destroyed and no code runs.
 * Type: mocked
 * LLM: None.
 * WebSearch: None.
 * PaperSources: None.
 * MCP: None.
 * OtherExternal: The owned Runner stub on loopback answers health and kernel teardown calls. Nothing is executed.
 * Credentials: Generated test credentials only.
 * CostSideEffects: Uses test-owned loopback services, app state and temporary files.
 */

import { test, expect } from "./owned-runner.fixture.js";

const TAGS = ["@category:st", "@status:reviewed", "@isolation:global", "@os:macos", "@arch:arm64", "@model:mock", "@mocked"];
const caseId = (id: string) => ({ annotation: { type: "case", description: id } });

test.describe("M09-01 approval mode: a rejected switch must not cost the kernel", { tag: TAGS }, () => {
  test.afterEach(async ({ runnerStub }) => { runnerStub.reset(); });

  // The HTTP layer asks the Runner to tear the kernel down before it asks the
  // store to validate the new mode, so a mode the store rejects has already
  // destroyed the persistent kernel while nothing about the Session changed.
  // Tracked as M09-01-C02; the assertion below states the contract the product
  // owes, and stays fixme until the teardown is moved behind the validation.
  test.fixme("E2E-M0901-17 a rejected approval mode does not tear down the kernel", caseId("E2E-M0901-17"), async ({ product, runnerStub, workspace }) => {
    const { sessionId } = workspace;
    const path = `/api/sessions/${sessionId}`;
    const before = await product.api(path);
    const baseline = runnerStub.teardowns.length;

    const refused = await product.api(path, { approvalMode: "not-a-mode" }, "PATCH", 400);
    expect(refused.error).toBe("Invalid approval mode");
    expect((await product.api(path)).approvalMode).toBe(before.approvalMode);
    expect(runnerStub.teardowns).toHaveLength(baseline);
  });
});
