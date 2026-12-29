/**
 * E2E-META
 * Purpose: Verify managed Python / R environment package sources, settings-page install routing and the environment revision catalog through the Desktop product API.
 * Steps:
 *   1. Verify that package source settings save and read back, that an unknown source or key is refused with the previous settings intact, that a settings-page install refuses local wheels, never forwards a workspace root and resolves its index and channels from the saved sources.
 *   2. Verify that the default environment must be an external environment that is ready, that a setup query is passed through without syncing the catalog before ready, that a revision whose snapshot does not match is refused with the whole catalog, and that the environment list answers 503 when the Runner can serve neither managed nor external environments.
 * Environment: Desktop Chromium, the real product API with the native executor, a loopback model fixture, and an owned loopback Runner stub. The API forwards setup queries, installs and the catalog sync to the stub, which answers the shapes the real Runner documents. No package is ever installed.
 * Type: mocked
 * LLM: Deterministic local model responses when a test sends a turn.
 * WebSearch: None.
 * PaperSources: None.
 * MCP: None.
 * OtherExternal: The owned Runner stub on loopback answers health, environment setup, the environment and revision catalogs, the revision snapshot and install calls. Nothing is installed and no snapshot is a real environment.
 * Credentials: Generated test credentials only.
 * CostSideEffects: Uses test-owned loopback services, app state and temporary files.
 */

import { test, expect } from "./owned-runner.fixture.js";

const SOURCES = "/api/environment-source-settings";
const TAGS = ["@category:st", "@status:reviewed", "@isolation:global", "@os:macos", "@arch:arm64", "@model:mock", "@mocked"];
const caseId = (id: string) => ({ annotation: { type: "case", description: id } });

/** The pip index each preset resolves to (config/external-urls.json). */
const PIP_INDEX: Record<string, string> = {
  upstream: "https://pypi.org/simple",
  tsinghua: "https://pypi.tuna.tsinghua.edu.cn/simple",
  ustc: "https://mirrors.ustc.edu.cn/pypi/simple",
  huawei: "https://mirrors.huaweicloud.com/repository/pypi/simple",
};
/** The conda channels each preset resolves to. */
const CONDA_CHANNELS: Record<string, string[]> = {
  upstream: ["conda-forge"],
  tsinghua: ["https://mirrors.tuna.tsinghua.edu.cn/anaconda/cloud/conda-forge"],
  ustc: ["https://mirrors.ustc.edu.cn/anaconda/cloud/conda-forge"],
};

async function current(product: any): Promise<{ condaSource: string; pipSource: string }> {
  return product.api(SOURCES);
}

async function restore(product: any) {
  await product.api(SOURCES, { condaSource: "upstream", pipSource: "upstream" }, "PUT");
}

test.describe("M09-05 managed environments: package sources, install routing and the revision catalog", { tag: TAGS }, () => {
  test.beforeEach(async ({ product }) => { await restore(product); });
  test.afterEach(async ({ product }) => { await restore(product); });

  // ─────────────────────────── PATH ───────────────────────────
  test("E2E-M0905-01 switching the pip source through all three mirrors reads back each time", caseId("E2E-M0905-01"), async ({ product, runnerStub }) => {
    for (const source of ["tsinghua", "ustc", "huawei"]) {
      const saved = await product.api(SOURCES, { pipSource: source }, "PUT");
      expect(saved).toEqual({ condaSource: "upstream", pipSource: source });
      expect(await current(product)).toEqual(saved);
    }
    expect(runnerStub.seen).toEqual([]);
  });

  test("E2E-M0905-02 switching the conda source reads back and leaves the pip source alone", caseId("E2E-M0905-02"), async ({ product }) => {
    for (const source of ["tsinghua", "ustc"]) {
      const saved = await product.api(SOURCES, { condaSource: source }, "PUT");
      expect(saved).toEqual({ condaSource: source, pipSource: "upstream" });
      expect(await current(product)).toEqual(saved);
    }
  });

  test("E2E-M0905-03 an empty update merges and keeps the settings already in force", caseId("E2E-M0905-03"), async ({ product }) => {
    await product.api(SOURCES, { pipSource: "ustc" }, "PUT");
    expect(await product.api(SOURCES, {}, "PUT")).toEqual({ condaSource: "upstream", pipSource: "ustc" });
    expect(await current(product)).toEqual({ condaSource: "upstream", pipSource: "ustc" });
  });

  // ─────────────────────────── STATE ───────────────────────────
  test("E2E-M0905-04 an unknown pip source is refused and the previous setting stands", caseId("E2E-M0905-04"), async ({ product }) => {
    await product.api(SOURCES, { pipSource: "tsinghua" }, "PUT");
    await product.api(SOURCES, { pipSource: "not-a-source" }, "PUT", 400);
    expect(await current(product)).toEqual({ condaSource: "upstream", pipSource: "tsinghua" });
  });

  test("E2E-M0905-05 an unknown key refuses the whole update", caseId("E2E-M0905-05"), async ({ product }) => {
    // The refusal is a plain Error whose message has none of the phrases the API
    // classifies as client input (error-classification.ts), so it surfaces as 500
    // rather than the 400 the sandbox-network and GitHub routes answer for the
    // same kind of mistake. Asserted as it behaves and recorded for review.
    await product.api(SOURCES, { condaSource: "tsinghua", extra: 1 }, "PUT", 500);
    expect(await current(product)).toEqual({ condaSource: "upstream", pipSource: "upstream" });
  });

  test("E2E-M0905-06 conda has no huawei preset and refuses it", caseId("E2E-M0905-06"), async ({ product }) => {
    await product.api(SOURCES, { condaSource: "huawei" }, "PUT", 400);
    expect(await current(product)).toEqual({ condaSource: "upstream", pipSource: "upstream" });
  });

  // ─────────────────────────── BOUND ───────────────────────────
  test("E2E-M0905-07 a settings-page install refuses a local wheel path", caseId("E2E-M0905-07"), async ({ product, runnerStub }) => {
    const refused = await product.api("/api/environments/env-managed-python/install", { packages: ["numpy", "/tmp/owned.whl"] }, "POST", 400);
    expect(refused.error).toMatch(/Local wheel paths require an Agent Session workspace/);
    expect(runnerStub.installs).toEqual([]);
  });

  test("E2E-M0905-08 a settings-page install never forwards a workspace root to the Runner", caseId("E2E-M0905-08"), async ({ product, runnerStub }) => {
    await product.api("/api/environments/env-managed-python/install", { packages: ["numpy"], workspaceRoot: "/owned/elsewhere" }, "POST", 201);
    expect(runnerStub.installs).toHaveLength(1);
    expect(runnerStub.installs[0]).not.toHaveProperty("workspaceRoot");
  });

  test("E2E-M0905-09 an install resolves its index and channels from the saved sources", caseId("E2E-M0905-09"), async ({ product, runnerStub }) => {
    await product.api(SOURCES, { condaSource: "tsinghua", pipSource: "ustc" }, "PUT");
    await product.api("/api/environments/env-managed-python/install", { packages: ["numpy"], manager: "pip" }, "POST", 201);
    await product.api("/api/environments/env-managed-python/install", { packages: ["numpy"], manager: "conda" }, "POST", 201);
    expect(runnerStub.installs.map((entry) => ({ channels: entry.channels, indexUrl: entry.indexUrl }))).toEqual([
      { channels: undefined, indexUrl: PIP_INDEX.ustc },
      { channels: CONDA_CHANNELS.tsinghua, indexUrl: undefined },
    ]);
  });

  // ─────────────────────────── RACE ───────────────────────────
  test("E2E-M0905-10 two concurrent source updates leave one of the two values in force", caseId("E2E-M0905-10"), async ({ product }) => {
    const results = await Promise.all([
      product.api(SOURCES, { pipSource: "tsinghua" }, "PUT"),
      product.api(SOURCES, { pipSource: "ustc" }, "PUT"),
    ]);
    const after = await current(product);
    expect(["tsinghua", "ustc"]).toContain(after.pipSource);
    expect(results.map((entry) => entry.pipSource)).toContain(after.pipSource);
    expect(after.condaSource).toBe("upstream");
  });

  // ─────────────────────────── FAULT ───────────────────────────
  test("E2E-M0905-11 a saved source survives an API restart", caseId("E2E-M0905-11"), async ({ product }) => {
    await product.api(SOURCES, { pipSource: "tsinghua" }, "PUT");
    await product.restartApi();
    expect(await current(product)).toEqual({ condaSource: "upstream", pipSource: "tsinghua" });
  });

  // ─────────────────────────── AUTH ───────────────────────────
  test("E2E-M0905-12 the default environment must be an external environment", caseId("E2E-M0905-12"), async ({ product }) => {
    await product.api("/api/environments"); // syncs the catalog from the stub
    const refused = await product.api("/api/environments/default", { environmentId: "env-managed-python" }, "PUT", 400);
    expect(refused.error).toMatch(/Default environment must be an external environment/);
    expect(await product.api("/api/environments/default")).toEqual({ environmentId: null });
  });

  test("E2E-M0905-13 the default environment refuses one that is not ready", caseId("E2E-M0905-13"), async ({ product, runnerStub }) => {
    runnerStub.environments = runnerStub.environments.map((entry) => entry.id === "env-external" ? { ...entry, status: "updating" } : entry);
    await product.api("/api/environments");
    const refused = await product.api("/api/environments/default", { environmentId: "env-external" }, "PUT", 400);
    expect(refused.error).toMatch(/Environment env-external is updating/);
    expect(await product.api("/api/environments/default")).toEqual({ environmentId: null });
  });

  // ─────────────────────────── DATA ───────────────────────────
  test("E2E-M0905-14 a setup query is passed through and does not sync the catalog before ready", caseId("E2E-M0905-14"), async ({ product, runnerStub }) => {
    runnerStub.setup = { error: null, message: "Owned install in progress", phase: "creating-python-base", state: "installing" };
    const setup = await product.api("/api/environment-setup");
    expect(setup).toMatchObject({ state: "installing", phase: "creating-python-base", message: "Owned install in progress" });
    expect(runnerStub.seen.filter((line) => /\/environments|\/environment-revisions/.test(line))).toEqual([]);
  });

  test("E2E-M0905-15 a revision whose snapshot hash does not match is refused with the whole catalog", caseId("E2E-M0905-15"), async ({ product, runnerStub }) => {
    await product.api("/api/environment-revisions"); // the good catalog is in place first
    const before = await product.api("/api/environment-revisions");
    runnerStub.corruptSnapshot = true;
    const refused = await product.api("/api/environment-revisions", undefined, "GET", 400);
    expect(refused.error).toMatch(/Runner snapshot does not match Environment Revision rev-numpy-1/);
    // The refusal wrote nothing: once the Runner answers honestly again the
    // catalog is exactly what it was before the bad revision arrived.
    runnerStub.corruptSnapshot = false;
    expect(await product.api("/api/environment-revisions")).toEqual(before);
  });

  test("E2E-M0905-16 the environment list refuses with 503 when the Runner can serve neither kind", caseId("E2E-M0905-16"), async ({ product, runnerStub }) => {
    runnerStub.scientificEnvs = { available: false, enabled: true, external: { readOnlyEnforced: false, supported: false }, languages: [], startersReady: false, unavailableReason: "Owned Runner has no scientific environments" };
    const refused = await product.api("/api/environments", undefined, "GET", 503);
    expect(refused.error).toBe("Owned Runner has no scientific environments");
  });
});
