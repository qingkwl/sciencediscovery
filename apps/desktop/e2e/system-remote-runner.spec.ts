/**
 * E2E-META
 * Purpose: Verify remote Runner registration, connection, credential handling and resource reading through the Desktop product API with an owned loopback Runner stub.
 * Steps:
 *   1. Verify that a self-deployed Runner registers through both entry paths, probes ready, connects, shows resources, disconnects and reconnects, and that deleting it removes it from the catalog.
 *   2. Verify that a rejected token still leaves a machine record with the reason, that an unreachable Runner fails a connect without losing the record, that a missing token, a malformed fingerprint, an invalid alias and the reserved id are refused, and that two concurrent registrations of one name leave one record.
 *   3. Verify that credentials never echo back, that a generated key pair returns only the public half, that registration survives an API restart, that the connect log is readable, and that a self-deployed Runner refuses host-key trust and credential writes.
 * Environment: Desktop Chromium, the real product API with the native executor, a loopback model fixture, and an owned loopback Runner stub. The API probes, connects to and reads resources from the stub over loopback HTTP as it would a self-deployed Runner. No SSH connection is made and nothing is deployed.
 * Type: mocked
 * LLM: None.
 * WebSearch: None.
 * PaperSources: None.
 * MCP: None.
 * OtherExternal: The owned Runner stub on loopback answers health, status, resources and the environment routes. Nothing is executed.
 * Credentials: Generated test credentials only.
 * CostSideEffects: Uses test-owned loopback services, app state and temporary files.
 */

import { test, expect } from "./owned-runner.fixture.js";

const TAGS = ["@category:st", "@status:reviewed", "@isolation:global", "@os:macos", "@arch:arm64", "@model:mock", "@mocked"];
const caseId = (id: string) => ({ annotation: { type: "case", description: id } });
const HOSTS = "/api/remote-hosts";
const TOKEN = "owned-remote-token-7f3a";

type Host = {
  alias: string;
  capabilities?: { platform?: string };
  connectionKind: string;
  endpoint?: { host: string; port: number };
  error?: string;
  hasToken?: boolean;
  id: string;
  reachability?: unknown;
  runnerStatus?: { resources?: unknown; state: string };
  status: string;
};

/** The stub's loopback address as a self-deployed Runner endpoint. */
function endpoint(runnerStub: { origin: string }) {
  const url = new URL(runnerStub.origin);
  return { host: url.hostname, port: Number(url.port), protocol: "http" as const };
}

/** Register the stub as a self-deployed Runner named `alias` and return the record. */
async function register(product: any, runnerStub: { origin: string }, alias: string, status = 201, extra: Record<string, unknown> = {}) {
  return product.api(HOSTS, { alias, connectionKind: "direct", endpoint: endpoint(runnerStub), token: TOKEN, ...extra }, "POST", status) as Promise<Host>;
}

async function listed(product: any): Promise<Host[]> {
  return product.api(HOSTS);
}

async function forget(product: any, id: string) {
  await product.api(`${HOSTS}/${id}`, undefined, "DELETE").catch(() => {});
}

test.describe("M09-08 remote Runner registration, connection, credentials and resources", { tag: TAGS }, () => {
  test.afterEach(async ({ product, runnerStub }) => {
    // Machine records outlive a test; remove what this test registered.
    for (const host of await listed(product).catch(() => [])) await forget(product, host.id);
    runnerStub.reset();
  });

  // ─────────────────────────── PATH ───────────────────────────
  test("E2E-M0908-01 a self-deployed Runner registers and probes ready", caseId("E2E-M0908-01"), async ({ product, runnerStub }) => {
    const host = await register(product, runnerStub, "owned-remote");
    expect(host).toMatchObject({ alias: "owned-remote", connectionKind: "direct", status: "ready" });
    expect(host.capabilities?.platform).toBe("Linux");
    expect(host.hasToken).toBe(true);
    expect(runnerStub.seen).toContain("GET /health");
    expect(runnerStub.seen).toContain("GET /status");
    expect(runnerStub.authorizationHeaders.some((line) => line.includes(TOKEN))).toBe(true);
  });

  test("E2E-M0908-02 a connected Runner shows resources and disconnects cleanly", caseId("E2E-M0908-02"), async ({ product, runnerStub }) => {
    const host = await register(product, runnerStub, "owned-remote");
    const connected = await product.api(`${HOSTS}/${host.id}/runner/connect`, {}, "POST", 200);
    expect(connected.state).toBe("ready");
    expect(connected.remoteVersion).toBe("owned-stub");

    const entry = (await listed(product))[0]!;
    expect(entry.runnerStatus?.state).toBe("ready");
    expect(entry.runnerStatus?.resources).toMatchObject({ memory: { totalBytes: 16_000_000_000 } });
    expect(entry.reachability).toBeUndefined();

    const disconnected = await product.api(`${HOSTS}/${host.id}/runner/disconnect`, {}, "POST", 200);
    expect(disconnected.state).not.toBe("ready");
    const after = (await listed(product))[0]!;
    expect(after.runnerStatus?.state).not.toBe("ready");
  });

  test("E2E-M0908-03 both registration entry paths create the same record", caseId("E2E-M0908-03"), async ({ product, runnerStub }) => {
    const viaHosts = await register(product, runnerStub, "owned-via-hosts");
    const viaRunners = await product.api("/api/runners", { alias: "owned-via-runners", connectionKind: "direct", endpoint: endpoint(runnerStub), token: TOKEN }, "POST", 201) as Host;
    expect(viaHosts.status).toBe("ready");
    expect(viaRunners.status).toBe("ready");
    expect((await listed(product)).map((entry) => entry.alias).sort()).toEqual(["owned-via-hosts", "owned-via-runners"]);
  });

  // ─────────────────────────── STATE ───────────────────────────
  test("E2E-M0908-04 a rejected token still leaves a machine record with the reason", caseId("E2E-M0908-04"), async ({ product, runnerStub }) => {
    runnerStub.statusResponse = { body: { error: "Owned Runner rejected the token" }, status: 401 };
    const host = await register(product, runnerStub, "owned-rejected");
    expect(host.status).toBe("error");
    expect(host.error).toMatch(/rejected this token/);
    expect((await listed(product)).map((entry) => entry.alias)).toContain("owned-rejected");
    expect(host.hasToken).toBe(true);
  });

  test("E2E-M0908-05 a disconnected Runner can be connected again", caseId("E2E-M0908-05"), async ({ product, runnerStub }) => {
    const host = await register(product, runnerStub, "owned-remote");
    await product.api(`${HOSTS}/${host.id}/runner/connect`, {}, "POST", 200);
    await product.api(`${HOSTS}/${host.id}/runner/disconnect`, {}, "POST", 200);
    const again = await product.api(`${HOSTS}/${host.id}/runner/connect`, {}, "POST", 200);
    expect(again.state).toBe("ready");
    expect((await listed(product))[0]!.runnerStatus?.state).toBe("ready");
  });

  test("E2E-M0908-06 deleting a Runner removes it from the catalog", caseId("E2E-M0908-06"), async ({ product, runnerStub }) => {
    const host = await register(product, runnerStub, "owned-remote");
    const deleted = await product.api(`${HOSTS}/${host.id}`, undefined, "DELETE", 200);
    expect(deleted).toEqual({ deleted: host.id });
    expect((await listed(product)).map((entry) => entry.id)).not.toContain(host.id);
  });

  // ─────────────────────────── BOUND ───────────────────────────
  test("E2E-M0908-07 a self-deployed Runner without a token is refused", caseId("E2E-M0908-07"), async ({ product, runnerStub }) => {
    const refused = await product.api(HOSTS, { alias: "owned-remote", connectionKind: "direct", endpoint: endpoint(runnerStub) }, "POST", 400);
    expect(refused.error).toBe("A self-deployed runner needs the token it was started with");
    expect((await listed(product)).map((entry) => entry.alias)).not.toContain("owned-remote");
  });

  test("E2E-M0908-08 a malformed host key fingerprint is refused", caseId("E2E-M0908-08"), async ({ product, runnerStub }) => {
    // Only an SSH machine has a host key; the record is created as SSH so the
    // fingerprint check is reached rather than the kind check.
    const host = await product.api(HOSTS, { alias: "owned-ssh", connectionKind: "ssh", port: 22, username: "owned" }, "POST", 201) as Host;
    expect(host.connectionKind).toBe("ssh");
    const refused = await product.api(`${HOSTS}/${host.id}/trust-host-key`, { algorithm: "ssh-ed25519", fingerprint: "nope" }, "POST", 400);
    expect(refused.error).toBe("The host key fingerprint is invalid");
  });

  test("E2E-M0908-09 an invalid alias is refused with 400 and the reserved id with the product's current 500", caseId("E2E-M0908-09"), async ({ product, runnerStub }) => {
    const badAlias = await product.api(HOSTS, { alias: "bad host!", connectionKind: "direct", endpoint: endpoint(runnerStub), token: TOKEN }, "POST", 400);
    expect(badAlias.error).toMatch(/must be an alias/);
    // The reserved-id rejection is a plain Error whose wording has none of the
    // client-input keywords the error classifier looks for, so it surfaces as
    // 500 instead of 400. Recorded as candidate issue M09-08-C01; asserted as
    // the product behaves today rather than weakening or changing anything.
    const reserved = await product.api(HOSTS, { id: "local", alias: "owned-local", connectionKind: "direct", endpoint: endpoint(runnerStub), token: TOKEN }, "POST", 500);
    expect(reserved.error).toBe("Internal server error");
    expect((await listed(product)).map((entry) => entry.alias)).not.toContain("owned-local");
  });

  // ─────────────────────────── RACE ───────────────────────────
  test("E2E-M0908-10 two concurrent registrations of one name leave one record", caseId("E2E-M0908-10"), async ({ product, runnerStub }) => {
    const results = await Promise.allSettled([
      register(product, runnerStub, "owned-remote"),
      register(product, runnerStub, "owned-remote"),
    ]);
    expect(results.filter((entry) => entry.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
    expect((await listed(product)).filter((entry) => entry.alias === "owned-remote")).toHaveLength(1);
  });

  // ─────────────────────────── FAULT ───────────────────────────
  test("E2E-M0908-11 an unreachable Runner fails the connect without losing the record", caseId("E2E-M0908-11"), async ({ product, runnerStub }) => {
    const host = await register(product, runnerStub, "owned-remote");
    runnerStub.healthDown = true;
    const failed = await product.api(`${HOSTS}/${host.id}/runner/connect`, {}, "POST", 503);
    expect(failed.state).not.toBe("ready");
    expect(failed.error).toMatch(/Could not reach the runner/);
    expect((await listed(product)).map((entry) => entry.id)).toContain(host.id);
  });

  // ─────────────────────────── AUTH ───────────────────────────
  test("E2E-M0908-12 credentials never echo back", caseId("E2E-M0908-12"), async ({ product, runnerStub }) => {
    const host = await register(product, runnerStub, "owned-remote");
    const raw = JSON.stringify(await product.api(HOSTS));
    expect(raw).not.toContain(TOKEN);
    expect(raw).not.toContain("password");
    expect(raw).not.toContain("privateKey");
    expect(host.hasToken).toBe(true);
    expect(host).not.toHaveProperty("token");
  });

  test("E2E-M0908-13 a generated key pair returns only the public half", caseId("E2E-M0908-13"), async ({ product }) => {
    const pair = await product.api(`${HOSTS}/generate-key`, {}, "POST", 200);
    expect(pair.publicKey).toMatch(/^ssh-/);
    expect(JSON.stringify(pair)).not.toContain("PRIVATE KEY");
    expect(typeof pair.privateKeyPath).toBe("string");
  });

  // ─────────────────────────── DATA ───────────────────────────
  test("E2E-M0908-14 a registration survives an API restart", caseId("E2E-M0908-14"), async ({ product, runnerStub }) => {
    const host = await register(product, runnerStub, "owned-remote");
    await product.restartApi();
    const after = (await listed(product)).find((entry) => entry.id === host.id);
    expect(after?.alias).toBe("owned-remote");
    expect(after?.hasToken).toBe(true);
  });

  test("E2E-M0908-15 the connect log is readable and tells the story", caseId("E2E-M0908-15"), async ({ product, runnerStub }) => {
    const host = await register(product, runnerStub, "owned-remote");
    await product.api(`${HOSTS}/${host.id}/runner/connect`, {}, "POST", 200);
    const log = await product.api(`/api/runners/${host.id}/connect-log`);
    expect(log.hostId).toBe(host.id);
    expect(log.entries.some((entry: unknown) => JSON.stringify(entry).includes("Token accepted"))).toBe(true);
    const missing = await product.api("/api/runners/owned-missing/connect-log", undefined, "GET", 404);
    expect(missing.error).toBe("Runner not found");
  });

  test("E2E-M0908-16 a self-deployed Runner refuses host-key trust and credential writes", caseId("E2E-M0908-16"), async ({ product, runnerStub }) => {
    const host = await register(product, runnerStub, "owned-remote");
    const trust = await product.api(`${HOSTS}/${host.id}/trust-host-key`, { algorithm: "ssh-ed25519", fingerprint: `SHA256:${"A".repeat(43)}` }, "POST", 409);
    expect(trust.error).toBe("Only SSH machines have a host key");
    const credentials = await product.api(`${HOSTS}/${host.id}/credentials`, { password: "owned" }, "PUT", 409);
    expect(credentials.error).toBe("Only SSH machines have login credentials");
  });
});
