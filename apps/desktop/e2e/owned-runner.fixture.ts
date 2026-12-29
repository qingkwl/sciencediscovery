import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { test as base, expect } from "./system-fixture.js";

/** A managed or external environment as the Runner reports it in `/environments`. */
type StubEnvironment = {
  createdAt: string;
  currentRevisionId: string;
  external?: { authorized?: boolean; interpreterPath: string; readOnlyEnforced: boolean };
  id: string;
  kind: "external" | "task";
  language: "python" | "r";
  name: string;
  status?: "failed" | "ready" | "updating";
  updatedAt: string;
};

type RunnerStub = {
  /** What `GET /environments` answers. */
  environments: StubEnvironment[];
  /** Whether `GET /environment-revisions` answers with a hash that does not match the snapshot bytes. */
  corruptSnapshot: boolean;
  /** Loopback origin the API process is pointed at. */
  origin: string;
  /** Every request line the stub answered, oldest first. */
  seen: string[];
  /** What `GET /health` reports under `scientificEnvs`. */
  scientificEnvs: { available: boolean; enabled: boolean; external?: { readOnlyEnforced: boolean; supported: boolean }; languages: string[]; startersReady: boolean; unavailableReason?: string };
  /** What `GET /environment-setup` answers. */
  setup: { error: string | null; message: string; phase: string; state: string };
  /** Request bodies of install / uninstall calls, in arrival order, with the environment id. */
  installs: Array<{ environmentId: string; packages: string[] } & Record<string, unknown>>;
  /** Reset the ledgers and the answers to their defaults. Called before every test. */
  reset: () => void;
};

const SNAPSHOT = JSON.stringify({ packages: ["numpy==2.3.1"], python: "3.12" });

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
      installs: [],
      reset() {
        fixture.environments = [
          { createdAt: "2026-12-29T00:00:00.000Z", currentRevisionId: "rev-numpy-1", id: "env-managed-python", kind: "task", language: "python", name: "Python (managed)", status: "ready", updatedAt: "2026-12-29T00:00:00.000Z" },
          { createdAt: "2026-12-29T00:00:00.000Z", currentRevisionId: "rev-ext-1", external: { interpreterPath: "/opt/owned/bin/python", readOnlyEnforced: true }, id: "env-external", kind: "external", language: "python", name: "Owned external", status: "ready", updatedAt: "2026-12-29T00:00:00.000Z" },
        ];
        fixture.corruptSnapshot = false;
        fixture.scientificEnvs = { available: true, enabled: true, languages: ["python", "r"], startersReady: true };
        fixture.setup = { error: null, message: "", phase: "complete", state: "ready" };
        fixture.seen.length = 0;
        fixture.installs.length = 0;
      },
    };
    fixture.reset();
    const server = createServer(async (request, response) => {
      const json = (status: number, body: unknown) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
      const url = request.url ?? "";
      const method = request.method ?? "";
      fixture.seen.push(`${method} ${url}`);
      if (url === "/health") {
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
      if (url === "/environments" && method === "GET") return json(200, fixture.environments);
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
      const install = url.match(/^\/environments\/([^/]+)\/(install|uninstall)$/);
      if (install && method === "POST") {
        let raw = ""; for await (const chunk of request) raw += chunk;
        const body = raw ? JSON.parse(raw) : {};
        fixture.installs.push({ environmentId: decodeURIComponent(install[1]!), ...body });
        const next = revision(`rev-owned-${fixture.installs.length}`, install[1]!, Array.isArray(body.packages) ? body.packages : []);
        return json(201, next);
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
