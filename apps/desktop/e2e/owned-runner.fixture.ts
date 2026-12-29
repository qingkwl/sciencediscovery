import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { test as base, expect } from "./system-fixture.js";

/** A managed or external environment as the Runner reports it in `/environments`. */
type StubEnvironment = {
  createdAt: string;
  currentRevisionId: string;
  external?: { authorized?: boolean; installAuthorized?: boolean; interpreterPath: string; readOnlyEnforced: boolean };
  id: string;
  kind: "external" | "task";
  language: "python" | "r";
  name: string;
  status?: "failed" | "ready" | "updating";
  updatedAt: string;
};

type RunnerStub = {
  /** Request bodies of `PUT /environments/:id/authorization`, in arrival order. */
  authorizations: Array<{ authorized: unknown; environmentId: string }>;
  /** What `POST /environments` answers: a status and a body. */
  createResponse: { body: unknown; status: number };
  /** What `GET /environments` answers. */
  environments: StubEnvironment[];
  /** Whether `GET /environment-revisions` answers with a hash that does not match the snapshot bytes. */
  corruptSnapshot: boolean;
  /** What `POST /environments/:id/install` answers: a status and a body. */
  installResponse: { body: unknown; status: number };
  /** Loopback origin the API process is pointed at. */
  origin: string;
  /** Every request line the stub answered, oldest first. */
  seen: string[];
  /** What `GET /health` reports under `scientificEnvs`. */
  scientificEnvs: { available: boolean; enabled: boolean; external?: { readOnlyEnforced: boolean; supported: boolean }; languages: string[]; startersReady: boolean; unavailableReason?: string };
  /** What `GET /environment-setup` answers. */
  setup: { error: string | null; message: string; phase: string; state: string };
  /** What `GET /status` answers: a status and a body. A non-200 answer lets a test prove a rejected token still leaves a machine record. */
  statusResponse: { body: unknown; status: number };
  /** Whether `GET /health` refuses the connection, so a test can prove a connect attempt fails without losing the record. */
  healthDown: boolean;
  /** Every `Authorization` header the stub received, in arrival order. */
  authorizationHeaders: string[];
  /** Request bodies of install / uninstall calls, in arrival order, with the environment id. */
  installs: Array<{ environmentId: string; packages: string[] } & Record<string, unknown>>;
  /** Request bodies of \`POST /kernels/teardown\`, in arrival order. */
  teardowns: Array<{ reason: string; sessionId: string }>;
  /** What \`POST /kernels/teardown\` answers; a non-200 status lets a test prove the write survives a failed teardown. */
  teardownResponse: { body: unknown; status: number };
  /** What `POST /environments/validate-external` answers: a status and a body. */
  validation: { body: unknown; status: number };
  /** Reset the ledgers and the answers to their defaults. Called before every test. */
  reset: () => void;
};

const SNAPSHOT = JSON.stringify({ packages: ["numpy==2.3.1"], python: "3.12" });
const VALID_EXTERNAL = {
  checkedAt: "2026-12-29T00:00:00.000Z", flavor: "standalone", inputPath: "/opt/owned/bin/python",
  interpreterPath: "/opt/owned/bin/python3.12", packages: [{ name: "numpy", version: "2.3.1" }],
  platform: "macos", prefixPath: "/opt/owned", pythonVersion: "3.12.7", status: "valid",
};

function revision(id: string, environmentId: string, packages: string[]) {
  const bytes = Buffer.from(SNAPSHOT);
  return {
    channels: ["conda-forge"],
    createdAt: "2026-12-29T00:00:00.000Z",
    environmentId,
    id,
    language: "python",
    languageVersion: "3.12",
    packages,
    packageSpecHash: createHash("sha256").update(packages.join("\n")).digest("hex"),
    platform: "linux",
    provisioner: "micromamba",
    runnerVersion: "owned-stub",
    snapshot: { hash: createHash("sha256").update(bytes).digest("hex"), size: bytes.length },
  };
}

const REVISIONS = [revision("rev-numpy-1", "env-managed-python", ["numpy==2.3.1"])];

/** Owned loopback stand-in for the Runner's environment catalog. The API
 * forwards setup queries, installs and the catalog sync to the Runner; this
 * stub answers each with the shape the real Runner documents and records every
 * body it receives, so a test can assert on what the API actually sent down.
 * No package is ever installed and no snapshot is a real environment. */
export const test = base.extend<{}, { runnerStub: RunnerStub }>({
  runnerStub: [async ({}, use) => {
    const fixture: RunnerStub = {
      environments: [],
      corruptSnapshot: false,
      origin: "",
      seen: [],
      scientificEnvs: { available: true, enabled: true, languages: ["python", "r"], startersReady: true },
      setup: { error: null, message: "", phase: "complete", state: "ready" },
      statusResponse: { body: {}, status: 200 },
      healthDown: false,
      authorizationHeaders: [],
      installs: [],
      teardowns: [],
      teardownResponse: { body: {}, status: 200 },
      authorizations: [],
      createResponse: { body: {}, status: 201 },
      installResponse: { body: {}, status: 201 },
      validation: { body: VALID_EXTERNAL, status: 200 },
      reset() {
        fixture.environments = [
          { createdAt: "2026-12-29T00:00:00.000Z", currentRevisionId: "rev-numpy-1", id: "env-managed-python", kind: "task", language: "python", name: "Python (managed)", status: "ready", updatedAt: "2026-12-29T00:00:00.000Z" },
          { createdAt: "2026-12-29T00:00:00.000Z", currentRevisionId: "rev-ext-1", external: { interpreterPath: "/opt/owned/bin/python", readOnlyEnforced: true }, id: "env-external", kind: "external", language: "python", name: "Owned external", status: "ready", updatedAt: "2026-12-29T00:00:00.000Z" },
        ];
        fixture.corruptSnapshot = false;
        fixture.scientificEnvs = { available: true, enabled: true, external: { readOnlyEnforced: true, supported: true }, languages: ["python", "r"], startersReady: true };
        fixture.setup = { error: null, message: "", phase: "complete", state: "ready" };
        fixture.statusResponse = { body: {}, status: 200 };
        fixture.healthDown = false;
        fixture.authorizationHeaders.length = 0;
        fixture.seen.length = 0;
        fixture.installs.length = 0;
        fixture.teardowns.length = 0;
        fixture.teardownResponse = { body: {}, status: 200 };
        fixture.authorizations.length = 0;
        fixture.createResponse = { body: {}, status: 201 };
        fixture.installResponse = { body: {}, status: 201 };
        fixture.validation = { body: VALID_EXTERNAL, status: 200 };
      },
    };
    fixture.reset();
    const server = createServer(async (request, response) => {
      const json = (status: number, body: unknown) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
      const url = request.url ?? "";
      const method = request.method ?? "";
      fixture.seen.push(`${method} ${url}`);
      if (request.headers.authorization) fixture.authorizationHeaders.push(String(request.headers.authorization));
      let raw = ""; for await (const chunk of request) raw += chunk;
      const body = raw ? JSON.parse(raw) : {};
      if (url === "/health") {
        if (fixture.healthDown) return json(503, { error: "Owned Runner stub is down" });
        return json(200, {
          platform: "linux", runnerVersion: "owned-stub", sandbox: "bubblewrap", status: "ok",
          scientificEnvs: fixture.scientificEnvs,
          sandboxNetwork: { supported: true },
        });
      }
      if (url === "/environment-setup" && method === "GET") return json(200, {
        allowedChannels: ["conda-forge"], completedAt: null, components: { conda: { state: "ready" }, micromamba: { state: "ready" } },
        error: fixture.setup.error, managedProvisioner: true, message: fixture.setup.message, networkPolicy: "allowed-channels",
        phase: fixture.setup.phase, provisioner: "micromamba", provisionerVersion: "owned",
        startedAt: null, starterPackages: { python: ["numpy"], r: [] }, state: fixture.setup.state,
        ...fixture.scientificEnvs.external ? { external: fixture.scientificEnvs.external } : {},
      });
      if (url === "/environment-setup" && method === "POST") return json(201, { state: "ready" });
      if (url === "/status" && method === "GET") return json(fixture.statusResponse.status, fixture.statusResponse.body);
      if (url === "/resources" && method === "GET") {
        return json(200, { cpu: { cores: 8, model: "Owned stub CPU", usagePercent: 12.5 }, disks: [{ mountPoint: "/", freeBytes: 50_000_000_000, totalBytes: 100_000_000_000 }], memory: { freeBytes: 8_000_000_000, totalBytes: 16_000_000_000 } });
      }
      if (url === "/environments" && method === "GET") return json(200, fixture.environments);
      if (url === "/environments/validate-external" && method === "POST") return json(fixture.validation.status, fixture.validation.body);
      if (url === "/environments" && method === "POST") return json(fixture.createResponse.status, fixture.createResponse.body);
      if (url === "/environment-revisions" && method === "GET") {
        const list = fixture.corruptSnapshot
          ? REVISIONS.map((entry) => ({ ...entry, snapshot: { ...entry.snapshot, hash: "0".repeat(64) } }))
          : REVISIONS;
        return json(200, list);
      }
      const snapshot = url.match(/^\/environment-revisions\/([^/]+)\/snapshot$/);
      if (snapshot && method === "GET") {
        response.writeHead(200, { "content-type": "application/octet-stream" });
        return response.end(SNAPSHOT);
      }
      const authorization = url.match(/^\/environments\/([^/]+)\/authorization$/);
      if (authorization && method === "PUT") {
        fixture.authorizations.push({ authorized: body.authorized, environmentId: decodeURIComponent(authorization[1]!) });
        if (typeof body.authorized !== "boolean") return json(400, { error: "authorized must be a boolean" });
        const target = fixture.environments.find((entry) => entry.id === decodeURIComponent(authorization[1]!));
        if (!target?.external) return json(404, { error: `Unknown external environment: ${authorization[1]}` });
        target.external.installAuthorized = body.authorized;
        return json(200, target);
      }
      const install = url.match(/^\/environments\/([^/]+)\/(install|uninstall)$/);
      if (install && method === "POST") {
        fixture.installs.push({ environmentId: decodeURIComponent(install[1]!), ...body });
        if (fixture.installResponse.status !== 201) return json(fixture.installResponse.status, fixture.installResponse.body);
        const next = revision(`rev-owned-${fixture.installs.length}`, install[1]!, Array.isArray(body.packages) ? body.packages : []);
        return json(201, next);
      }
      if (url === "/kernels/teardown" && method === "POST") {
        fixture.teardowns.push({ reason: String(body.reason), sessionId: String(body.sessionId) });
        if (fixture.teardownResponse.status !== 200) return json(fixture.teardownResponse.status, fixture.teardownResponse.body);
        return json(200, { count: 1, reason: String(body.reason) });
      }
      return json(404, { error: "Owned Runner stub has no such route" });
    });
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    fixture.origin = `http://127.0.0.1:${(server.address() as any).port}`;
    try { await use(fixture); } finally {
      server.closeAllConnections();
      await new Promise<void>(done => server.close(() => done()));
    }
  }, { scope: "worker" }],
  productEnvironment: [async ({ runnerStub }, use) => {
    // The stub is a worker fixture, so its origin exists before the API process is
    // launched and the URL can be baked into that process like M09-03's Evolve stub.
    await use({ SCIENCE_AGENT_EXECUTOR: "native", SCIENCE_AGENT_RUNNER_URL: runnerStub.origin });
  }, { scope: "worker" }],
});

/** Evidence belongs to the test that produced it. The stub is a worker fixture
 * (its URL is baked into the API process), so its ledgers are cleared here
 * before every test rather than by restarting the server. */
test.beforeEach(async ({ runnerStub }) => { runnerStub.reset(); });

export { expect };
