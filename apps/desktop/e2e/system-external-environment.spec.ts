/**
 * E2E-META
 * Purpose: Verify external Python environment registration, validation and install authorization through the Desktop product API and settings UI.
 * Steps:
 *   1. Verify that an external environment validates and registers, that install authorization reads back after each change, that an unauthorized install is refused with the fixed local wording, that a duplicate name is refused, and that the Runner's status codes pass through for environment routes.
 *   2. Verify that the settings dialog requires a non-invalid validation before Save is enabled, shows valid, warning and invalid outcomes, clears the result when the path changes, and shows the error with no result when validation itself fails.
 * Environment: Desktop Chromium, the real product API with the native executor, a loopback model fixture, and an owned loopback Runner stub. The API forwards validation, registration, authorization and install calls to the stub, which answers the shapes and status codes the real Runner documents. No interpreter is probed and no package is installed.
 * Type: mocked
 * LLM: Deterministic local model responses when a test sends a turn.
 * WebSearch: None.
 * PaperSources: None.
 * MCP: None.
 * OtherExternal: The owned Runner stub on loopback answers health, environment setup, the environment and revision catalogs, validation, registration, authorization and install calls. Nothing is installed and no interpreter is probed.
 * Credentials: Generated test credentials only.
 * CostSideEffects: Uses test-owned loopback services, app state and temporary files.
 */

import { test, expect } from "./owned-runner.fixture.js";

const TAGS = ["@category:st", "@status:reviewed", "@isolation:global", "@os:macos", "@arch:arm64", "@model:mock", "@mocked"];
const caseId = (id: string) => ({ annotation: { type: "case", description: id } });
const ENVIRONMENTS = "/api/environments";
const NOT_AUTHORIZED = "Package installation is not authorized for this external environment; enable it in Settings, Runtime environments.";
const PIP_ONLY = "External environments support pip installs only.";

type Listed = { external?: { installAuthorized?: boolean }; id: string; kind: string; name?: string };

async function listed(product: any): Promise<Listed[]> {
  await product.api(ENVIRONMENTS); // syncs the catalog from the stub
  return product.api(ENVIRONMENTS);
}

/** Open the Add-existing-environment dialog inside the built-in Runner's pane. */
async function openExternalDialog(page: any, openSettings: any) {
  const dialog = await openSettings("Runtime environments");
  await dialog.getByRole("button", { name: /Built-in Runner/ }).click();
  const pane = dialog.getByRole("button", { name: "Add existing environment", exact: true });
  await pane.click();
  return page.getByRole("dialog", { name: "Add existing environment", exact: true });
}

test.describe("M09-06 external Python environment: validation, registration and install authorization", { tag: TAGS }, () => {
  test.afterEach(async ({ runnerStub }) => { runnerStub.reset(); });

  // ─────────────────────────── PATH ───────────────────────────
  test("E2E-M0906-01 a valid interpreter registers as an external environment", caseId("E2E-M0906-01"), async ({ product, runnerStub }) => {
    // The real Runner registers the environment and its catalog lists it from
    // then on; the stub is told to do the same so the API's post-create sync
    // finds what the create call returned.
    const registered = { createdAt: "2026-12-29T00:00:00.000Z", currentRevisionId: "rev-ext-ui-1", external: { interpreterPath: "/opt/owned/bin/python3.12", readOnlyEnforced: true }, id: "env-external-ui", kind: "external" as const, language: "python" as const, name: "Owned registered", status: "ready" as const, updatedAt: "2026-12-29T00:00:00.000Z" };
    runnerStub.createResponse = { body: registered, status: 201 };
    runnerStub.environments = [...runnerStub.environments, registered];
    const created = await product.api(ENVIRONMENTS, { interpreterPath: "/opt/owned/bin/python", kind: "external", language: "python", name: "Owned registered" }, "POST", 201);
    expect(created).toMatchObject({ id: "env-external-ui", kind: "external", name: "Owned registered", external: { interpreterPath: "/opt/owned/bin/python3.12" } });
    expect((await listed(product)).map((entry) => entry.id)).toContain("env-external-ui");
    expect(runnerStub.seen).toContain("POST /environments");
  });

  test("E2E-M0906-02 install authorization reads back after each change", caseId("E2E-M0906-02"), async ({ product, runnerStub }) => {
    const authorized = await product.api(`${ENVIRONMENTS}/env-external/authorization`, { authorized: true }, "PUT");
    expect(authorized.external.installAuthorized).toBe(true);
    expect((await listed(product)).find((entry) => entry.id === "env-external")?.external?.installAuthorized).toBe(true);
    const revoked = await product.api(`${ENVIRONMENTS}/env-external/authorization`, { authorized: false }, "PUT");
    expect(revoked.external.installAuthorized).toBe(false);
    expect((await listed(product)).find((entry) => entry.id === "env-external")?.external?.installAuthorized).toBe(false);
    expect(runnerStub.authorizations).toEqual([{ authorized: true, environmentId: "env-external" }, { authorized: false, environmentId: "env-external" }]);
  });

  test("E2E-M0906-03 the settings dialog enables Save only after a validation that is not invalid", caseId("E2E-M0906-03"), async ({ page, openSettings, runnerStub }) => {
    const modal = await openExternalDialog(page, openSettings);
    await modal.getByLabel("Name", { exact: true }).fill("Owned UI environment");
    await modal.getByLabel("Interpreter path", { exact: true }).fill("/opt/owned/bin/python");
    const save = modal.getByRole("button", { name: "Save", exact: true });
    await expect(save).toBeDisabled();
    await modal.getByRole("button", { name: "Validate", exact: true }).click();
    await expect(modal.getByRole("status")).toContainText("Available");
    await expect(modal.getByRole("status")).toContainText("/opt/owned/bin/python3.12");
    await expect(modal.getByRole("status")).toContainText("numpy 2.3.1");
    await expect(save).toBeEnabled();
    expect(runnerStub.seen.filter((line) => line.startsWith("POST /environments/validate-external"))).toHaveLength(1);
  });

  // ─────────────────────────── STATE ───────────────────────────
  test("E2E-M0906-04 an unauthorized install is refused with the fixed local wording", caseId("E2E-M0906-04"), async ({ product, runnerStub }) => {
    runnerStub.installResponse = { body: { code: "ENVIRONMENT_NOT_AUTHORIZED", error: "Owned Runner wording that must not be copied" }, status: 400 };
    const refused = await product.api(`${ENVIRONMENTS}/env-external/install`, { packages: ["numpy"] }, "POST", 400);
    expect(refused.error).toBe(NOT_AUTHORIZED);
    expect(runnerStub.installs.map((entry) => entry.environmentId)).toEqual(["env-external"]);
  });

  test("E2E-M0906-05 the settings dialog keeps Save disabled when validation says invalid", caseId("E2E-M0906-05"), async ({ page, openSettings, runnerStub }) => {
    runnerStub.validation = { body: { checkedAt: "2026-12-29T00:00:00.000Z", error: "The sandbox cannot execute this interpreter read-only", inputPath: "/opt/owned/bin/python", platform: "macos", status: "invalid" }, status: 200 };
    const modal = await openExternalDialog(page, openSettings);
    await modal.getByLabel("Name", { exact: true }).fill("Owned UI environment");
    await modal.getByLabel("Interpreter path", { exact: true }).fill("/opt/owned/bin/python");
    await modal.getByRole("button", { name: "Validate", exact: true }).click();
    await expect(modal.getByRole("status")).toContainText("Unavailable");
    await expect(modal.getByRole("status")).toContainText("The sandbox cannot execute this interpreter read-only");
    await expect(modal.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  });

  test("E2E-M0906-06 a duplicate name is refused and the catalog does not grow", caseId("E2E-M0906-06"), async ({ product, runnerStub }) => {
    const before = await listed(product);
    runnerStub.createResponse = { body: { code: "ENVIRONMENT_NAME_TAKEN", error: "Environment name already exists: Owned external" }, status: 400 };
    const refused = await product.api(ENVIRONMENTS, { interpreterPath: "/opt/owned/bin/python", kind: "external", language: "python", name: "Owned external" }, "POST", 400);
    expect(refused.error).toMatch(/already exists/);
    expect(await listed(product)).toEqual(before);
  });

  // ─────────────────────────── BOUND ───────────────────────────
  test("E2E-M0906-07 authorization refuses a non-boolean before reaching the Runner", caseId("E2E-M0906-07"), async ({ product, runnerStub }) => {
    for (const body of [{ authorized: "yes" }, {}]) {
      const refused = await product.api(`${ENVIRONMENTS}/env-external/authorization`, body, "PUT", 400);
      expect(refused.error).toBe("authorized must be a boolean");
    }
    expect(runnerStub.authorizations).toEqual([]);
  });

  test("E2E-M0906-08 the settings dialog allows Save on a warning and shows it", caseId("E2E-M0906-08"), async ({ page, openSettings, runnerStub }) => {
    runnerStub.validation = { body: { checkedAt: "2026-12-29T00:00:00.000Z", inputPath: "/opt/owned/bin/python", interpreterPath: "/opt/owned/bin/python3.12", platform: "macos", pythonVersion: "3.12.7", status: "warning", warning: "Owned warning: the environment root is world-writable" }, status: 200 };
    const modal = await openExternalDialog(page, openSettings);
    await modal.getByLabel("Name", { exact: true }).fill("Owned UI environment");
    await modal.getByLabel("Interpreter path", { exact: true }).fill("/opt/owned/bin/python");
    await modal.getByRole("button", { name: "Validate", exact: true }).click();
    await expect(modal.getByRole("status")).toContainText("Available (with a warning)");
    await expect(modal.getByRole("status")).toContainText("Owned warning: the environment root is world-writable");
    await expect(modal.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  });

  test("E2E-M0906-09 validation refuses a missing or blank interpreter path", caseId("E2E-M0906-09"), async ({ product, runnerStub }) => {
    for (const body of [{}, { interpreterPath: "   " }]) {
      const refused = await product.api(`${ENVIRONMENTS}/validate-external`, body, "POST", 400);
      expect(refused.error).toBe("interpreterPath is required");
    }
    expect(runnerStub.seen).toEqual([]);
  });

  // ─────────────────────────── RACE ───────────────────────────
  test("E2E-M0906-10 two concurrent authorization changes both succeed and the last one wins", caseId("E2E-M0906-10"), async ({ product, runnerStub }) => {
    const results = await Promise.all([
      product.api(`${ENVIRONMENTS}/env-external/authorization`, { authorized: true }, "PUT"),
      product.api(`${ENVIRONMENTS}/env-external/authorization`, { authorized: false }, "PUT"),
    ]);
    expect(results.map((entry) => entry.external.installAuthorized).sort()).toEqual([false, true]);
    const last = runnerStub.authorizations.at(-1)!.authorized;
    expect((await listed(product)).find((entry) => entry.id === "env-external")?.external?.installAuthorized).toBe(last);
  });

  // ─────────────────────────── FAULT ───────────────────────────
  test("E2E-M0906-11 a failed validation request shows the error and no result", caseId("E2E-M0906-11"), async ({ page, openSettings, runnerStub }) => {
    runnerStub.validation = { body: { error: "Owned Runner cannot probe right now" }, status: 500 };
    const modal = await openExternalDialog(page, openSettings);
    await modal.getByLabel("Name", { exact: true }).fill("Owned UI environment");
    await modal.getByLabel("Interpreter path", { exact: true }).fill("/opt/owned/bin/python");
    await modal.getByRole("button", { name: "Validate", exact: true }).click();
    await expect(modal.getByRole("alert")).toBeVisible();
    await expect(modal.locator(".environment-details")).toHaveCount(0);
    await expect(modal.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  });

  // ─────────────────────────── AUTH ───────────────────────────
  test("E2E-M0906-12 an authorized install succeeds and the environment stays external", caseId("E2E-M0906-12"), async ({ product }) => {
    await product.api(`${ENVIRONMENTS}/env-external/authorization`, { authorized: true }, "PUT");
    const installed = await product.api(`${ENVIRONMENTS}/env-external/install`, { packages: ["numpy"], manager: "pip" }, "POST", 201);
    expect(installed.status).toBe("succeeded");
    expect(installed.environment).toMatchObject({ id: "env-external", kind: "external" });
    expect(installed.revision.environmentId).toBe("env-external");
  });

  test("E2E-M0906-13 an external install with a non-pip manager is refused with the fixed wording", caseId("E2E-M0906-13"), async ({ product, runnerStub }) => {
    runnerStub.installResponse = { body: { code: "ENVIRONMENT_PIP_ONLY", error: "Owned Runner wording that must not be copied" }, status: 400 };
    const refused = await product.api(`${ENVIRONMENTS}/env-external/install`, { packages: ["numpy"], manager: "conda" }, "POST", 400);
    expect(refused.error).toBe(PIP_ONLY);
  });

  // ─────────────────────────── DATA ───────────────────────────
  test("E2E-M0906-14 a validation result passes through unchanged", caseId("E2E-M0906-14"), async ({ product, runnerStub }) => {
    const result = await product.api(`${ENVIRONMENTS}/validate-external`, { interpreterPath: "/opt/owned" }, "POST");
    expect(result).toEqual(runnerStub.validation.body);
    expect(result).toMatchObject({ status: "valid", pythonVersion: "3.12.7", prefixPath: "/opt/owned", packages: [{ name: "numpy", version: "2.3.1" }] });
  });

  test("E2E-M0906-15 changing the path clears the previous validation result", caseId("E2E-M0906-15"), async ({ page, openSettings }) => {
    const modal = await openExternalDialog(page, openSettings);
    await modal.getByLabel("Name", { exact: true }).fill("Owned UI environment");
    const path = modal.getByLabel("Interpreter path", { exact: true });
    await path.fill("/opt/owned/bin/python");
    await modal.getByRole("button", { name: "Validate", exact: true }).click();
    await expect(modal.getByRole("status")).toContainText("Available");
    await path.fill("/opt/other/bin/python");
    await expect(modal.locator(".environment-details")).toHaveCount(0);
    await expect(modal.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  });

  test("E2E-M0906-16 validation is refused when the Runner cannot serve external environments", caseId("E2E-M0906-16"), async ({ product, runnerStub }) => {
    runnerStub.scientificEnvs = { ...runnerStub.scientificEnvs, external: { readOnlyEnforced: false, supported: false } };
    // A Runner refusal without one of the known codes is passed through by
    // status only: the API never copies remote wording it cannot classify.
    runnerStub.validation = { body: { error: "External environments are not supported on this Runner" }, status: 400 };
    const refused = await product.api(`${ENVIRONMENTS}/validate-external`, { interpreterPath: "/opt/owned/bin/python" }, "POST", 400);
    expect(refused.error).toBe("Runner request failed (400)");
    expect((await listed(product)).some((entry) => entry.name === "Owned UI environment")).toBe(false);
  });
});
