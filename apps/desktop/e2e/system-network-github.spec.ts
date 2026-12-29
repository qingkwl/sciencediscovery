// Copyright (C) 2026-2026 Huawei Technologies Co., Ltd.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
// http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
/**
 * E2E-META
 * Purpose: Prove against the real local Control API that the sandbox network policy and the GitHub read-only token enforce the contracts the unit suites pin, at the HTTP entry the Desktop uses.
 * Steps:
 *   1. Save each sandbox network mode, a normalized domain list and a loopback entry, and read the policy back.
 *   2. Move allowlist to open with stale domains (refused) and to none (accepted, domains kept), then observe the Permission Epoch rotate.
 *   3. Submit every refused domain class, the mode/domain cross rules and malformed bodies one at a time; each must answer 400 and leave the stored policy untouched.
 *   4. Race two policy saves and restart the API to prove the write survives.
 *   5. Register, replace and remove a GitHub token; a malformed token must be refused and the value must never be echoed.
 *   6. Check the token never reaches the rendered page and that the settings hint follows the api.github.com matcher.
 * Environment: Desktop Chromium with a loopback Control API and an isolated Store. JiuwenSwarm is attached when the system fixture starts.
 * Type: mocked
 * LLM: Deterministic local model responses when a test sends a turn.
 * WebSearch: None.
 * PaperSources: None.
 * MCP: None.
 * OtherExternal: No external service calls required.
 * Credentials: Generated test credentials only.
 * CostSideEffects: Uses test-owned loopback services, app state and temporary files.
 */

import { test, expect } from "./system-fixture.js";

// The native executor is the API's own agent loop; no external Swarm or
// Hyperbot deployment is needed to exercise the settings HTTP surface.
test.use({ productEnvironment: { SCIENCE_AGENT_EXECUTOR: "native" } });

const NET = "/api/sandbox-network-settings";
const GH = "/api/github-access-settings";
const TAGS = ["@category:st", "@status:reviewed", "@isolation:global", "@os:macos", "@arch:arm64", "@model:mock", "@mocked"];

/** Reset to the always-valid baseline so a case starts from a known policy. */
async function baseline(product: { api: (path: string, body?: unknown, method?: string, status?: number) => Promise<any> }) {
  return product.api(NET, { mode: "none", allowedDomains: [] }, "PUT");
}

/** PUT expecting refusal; returns the parsed error body. */
const refused = (product: { api: (path: string, body?: unknown, method?: string, status?: number) => Promise<any> }, body: unknown) =>
  product.api(NET, body, "PUT", 400);

test.describe("Sandbox network policy and GitHub read-only token", () => {
  test.beforeEach(async ({ product }) => { await baseline(product); });

  // ---- PATH ----
  test("PATH 01: each of the three modes saves and reads back", { tag: TAGS }, async ({ product }) => {
    await product.api(NET, { mode: "domain-allowlist", allowedDomains: ["pypi.org"] }, "PUT");
    expect(await product.api(NET)).toMatchObject({ mode: "domain-allowlist", allowedDomains: ["pypi.org"] });
    await product.api(NET, { mode: "open", allowedDomains: [] }, "PUT");
    expect(await product.api(NET)).toMatchObject({ mode: "open", allowedDomains: [] });
    await product.api(NET, { mode: "none", allowedDomains: [] }, "PUT");
    expect(await product.api(NET)).toMatchObject({ mode: "none", allowedDomains: [] });
  });

  test("PATH 02: domain entries are lower-cased, de-duplicated and sorted", { tag: TAGS }, async ({ product }) => {
    const saved = await product.api(NET, { mode: "domain-allowlist", allowedDomains: ["PYPI.ORG", "*.Example.org:443", "pypi.org"] }, "PUT");
    expect(saved.allowedDomains).toEqual(["*.example.org:443", "pypi.org"]);
    expect((await product.api(NET)).allowedDomains).toEqual(["*.example.org:443", "pypi.org"]);
  });

  test("PATH 03: a loopback entry is accepted and matched on its own host string", { tag: TAGS }, async ({ product }) => {
    await product.api(NET, { mode: "domain-allowlist", allowedDomains: ["127.0.0.1:8000"] }, "PUT");
    expect((await product.api(NET)).allowedDomains).toEqual(["127.0.0.1:8000"]);
  });

  // ---- STATE ----
  test("STATE 04: moving to open with stale domains is refused and keeps the allowlist", { tag: TAGS }, async ({ product }) => {
    await product.api(NET, { mode: "domain-allowlist", allowedDomains: ["pypi.org"] }, "PUT");
    const error = await refused(product, { mode: "open", allowedDomains: ["pypi.org"] });
    expect(error.error).toContain("does not use allowed domains");
    expect(await product.api(NET)).toMatchObject({ mode: "domain-allowlist", allowedDomains: ["pypi.org"] });
  });

  test("STATE 05: moving to none keeps the domain list for a later return", { tag: TAGS }, async ({ product }) => {
    await product.api(NET, { mode: "domain-allowlist", allowedDomains: ["pypi.org"] }, "PUT");
    const saved = await product.api(NET, { mode: "none", allowedDomains: ["pypi.org"] }, "PUT");
    expect(saved).toMatchObject({ mode: "none", allowedDomains: ["pypi.org"] });
    expect(await product.api(NET)).toMatchObject({ mode: "none", allowedDomains: ["pypi.org"] });
  });

  test("STATE 06: a policy change rotates the Permission Epoch of every open session", { tag: TAGS }, async ({ product, workspace }) => {
    const before = await product.api(`/api/sessions/${workspace.sessionId}`);
    expect(before.permissionEpochId).toBeTruthy();
    await product.api(NET, { mode: "domain-allowlist", allowedDomains: ["pypi.org"] }, "PUT");
    const after = await product.api(`/api/sessions/${workspace.sessionId}`);
    expect(after.permissionEpochId).not.toBe(before.permissionEpochId);
    const epoch = await product.api(`/api/sessions/${workspace.sessionId}/permission-epoch`);
    expect(epoch.id).toBe(after.permissionEpochId);
    expect(epoch.reason).toMatch(/Sandbox network access policy changed/);
    // The epoch freezes the new policy: its network snapshot must carry the
    // saved mode and a content-derived revision, not the "none" sentinel.
    expect(epoch.networkPolicy).toBe("domain-allowlist");
    expect(epoch.networkAccess).toMatchObject({ mode: "domain-allowlist", allowedDomains: ["pypi.org"] });
    expect(epoch.networkAccess.revision).not.toBe("none");
  });

  // ---- BOUND ----
  test("BOUND 07: every refused domain class answers 400 and leaves the stored policy untouched", { tag: TAGS }, async ({ product }) => {
    const base = await product.api(NET);
    const refusedBodies: Array<[unknown, RegExp]> = [
      [[""], /must not be empty/],
      [["https://x.org/p"], /must be a bare host/],
      [["x.org:0"], /invalid port/],
      [["1.2.3.4"], /not an IP address/],
      [["10.0.0.1"], /not an IP address/],
      [["a"], /not a valid domain name/],
      [["x.org:abc"], /invalid port/],
    ];
    for (const [domains, message] of refusedBodies) {
      const error = await refused(product, { mode: "domain-allowlist", allowedDomains: domains });
      expect(error.error).toMatch(message);
      expect(await product.api(NET)).toEqual(base);
    }
  });

  test("BOUND 08: mode and domain cross rules are refused", { tag: TAGS }, async ({ product }) => {
    const base = await product.api(NET);
    for (const body of [
      { mode: "domain-allowlist", allowedDomains: [] },
      { mode: "open", allowedDomains: ["pypi.org"] },
      { mode: "unlimited", allowedDomains: [] },
    ]) {
      const error = await refused(product, body);
      expect(error.error).toBeTruthy();
      expect(await product.api(NET)).toEqual(base);
    }
  });

  test("BOUND 09: unknown keys and wrong types are refused", { tag: TAGS }, async ({ product }) => {
    const base = await product.api(NET);
    for (const body of [
      { mode: "none", allowedDomains: [], foo: 1 },
      { mode: "domain-allowlist", allowedDomains: "pypi.org" },
      { mode: "domain-allowlist", allowedDomains: ["pypi.org"], allowPrivateNetwork: "yes" },
      { mode: "domain-allowlist", allowedDomains: ["pypi.org"], domainNotes: { "pypi.org": 7 } },
    ]) {
      const error = await refused(product, body);
      expect(error.error).toBeTruthy();
      expect(await product.api(NET)).toEqual(base);
    }
  });

  // ---- RACE ----
  test("RACE 10: two concurrent policy saves both land and the final policy is one of them", { tag: TAGS }, async ({ product }) => {
    const [a, b] = await Promise.all([
      product.api(NET, { mode: "domain-allowlist", allowedDomains: ["a.org"] }, "PUT"),
      product.api(NET, { mode: "domain-allowlist", allowedDomains: ["b.org"] }, "PUT"),
    ]);
    expect(a.mode).toBe("domain-allowlist");
    expect(b.mode).toBe("domain-allowlist");
    const final = await product.api(NET);
    expect([["a.org"], ["b.org"]]).toContainEqual(final.allowedDomains);
  });

  // ---- FAULT ----
  test("FAULT 11: a saved policy survives an API restart", { tag: TAGS }, async ({ product }) => {
    const saved = await product.api(NET, { mode: "domain-allowlist", allowedDomains: ["pypi.org", "*.example.org"] }, "PUT");
    await product.restartApi();
    expect(await product.api(NET)).toEqual(saved);
  });
});

const GH_TAGS = [...TAGS];
const GH_TOKEN_A = "ghp_" + "a".repeat(36);
const GH_TOKEN_B = "ghp_" + "b".repeat(36);

test.describe("GitHub read-only token", () => {
  test.beforeEach(async ({ product }) => { await product.api(GH, { token: null }, "PUT"); });

  test("AUTH 12: a malformed token is refused and nothing is stored", { tag: GH_TAGS }, async ({ product }) => {
    const base = await product.api(GH);
    for (const token of ["not-a-token", "", "ghp_", "ghp_has spaces", "github_pat_", "x".repeat(20_000)]) {
      const error = await product.api(GH, { token }, "PUT", 400);
      expect(error.error).toBeTruthy();
      expect(await product.api(GH)).toEqual(base);
    }
  });

  test("AUTH 12b: register, replace and remove the token through the API", { tag: GH_TAGS }, async ({ product }) => {
    const first = await product.api(GH, { token: GH_TOKEN_A }, "PUT");
    expect(first).toMatchObject({ tokenConfigured: true, changed: true });
    expect(first).not.toHaveProperty("token");
    expect(await product.api(GH)).toMatchObject({ tokenConfigured: true });
    const again = await product.api(GH, { token: GH_TOKEN_A }, "PUT");
    expect(again).toMatchObject({ tokenConfigured: true, changed: false });
    const replaced = await product.api(GH, { token: GH_TOKEN_B }, "PUT");
    expect(replaced).toMatchObject({ tokenConfigured: true, changed: true });
    const removed = await product.api(GH, { token: null }, "PUT");
    expect(removed).toMatchObject({ tokenConfigured: false, changed: true });
    expect(await product.api(GH)).toMatchObject({ tokenConfigured: false });
    const noop = await product.api(GH, { token: null }, "PUT");
    expect(noop).toMatchObject({ tokenConfigured: false, changed: false });
  });

  test("AUTH 12c: a token update refuses unknown keys and non-object bodies", { tag: GH_TAGS }, async ({ product }) => {
    for (const body of [{ token: GH_TOKEN_A, scope: "repo" }, {}, { token: 42 }, []]) {
      const error = await product.api(GH, body, "PUT", 400);
      expect(error.error).toBeTruthy();
    }
    expect(await product.api(GH)).toMatchObject({ tokenConfigured: false });
  });

  test("DATA 13: the token value never reaches a GET response or the rendered page", { tag: GH_TAGS }, async ({ product, page, openSettings }) => {
    await product.api(GH, { token: GH_TOKEN_A }, "PUT");
    const read = JSON.stringify(await product.api(GH));
    expect(read).not.toContain(GH_TOKEN_A);
    expect(read).not.toContain("ghp_");
    await openSettings("GitHub access");
    await expect(page.getByText("Configured", { exact: true })).toBeVisible();
    expect(await page.content()).not.toContain(GH_TOKEN_A);
    // The input is a password field and starts empty on every open.
    await page.getByRole("button", { name: "Replace", exact: true }).click();
    const input = page.getByLabel("Token", { exact: true });
    await expect(input).toHaveAttribute("type", "password");
    await expect(input).toHaveValue("");
    await expect(input).toHaveAttribute("autocomplete", "new-password");
  });

  test("DATA 14: the settings hint follows the api.github.com matcher", { tag: GH_TAGS }, async ({ product, page, openSettings }) => {
    const HINT = "does not allow api.github.com";
    const hint = () => page.getByRole("status").filter({ hasText: HINT });
    await openSettings("GitHub access");
    await expect(hint()).toBeVisible();
    for (const [domains, visible] of [
      [["api.github.com"], false],
      [["*.github.com"], false],
      [["github.com"], true],
      [["api.github.com:8443"], true],
    ] as Array<[string[], boolean]>) {
      await product.api(NET, { mode: "domain-allowlist", allowedDomains: domains }, "PUT");
      await page.reload();
      await openSettings("GitHub access");
      if (visible) await expect(hint()).toBeVisible();
      else await expect(hint()).toHaveCount(0);
    }
  });
});
