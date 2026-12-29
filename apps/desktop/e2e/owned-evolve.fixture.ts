import { createServer, type ServerResponse } from "node:http";
import { test as base, expect } from "./system-fixture.js";

type Probe = { baseline: number; flat: boolean; label: string; worsened: number | null };

type EvolveStub = {
  origin: string;
  /** Every request path the stub answered, oldest first. */
  seen: string[];
  /** Request bodies of `POST /probe`, in arrival order. */
  probes: Array<Record<string, any>>;
  /** Request bodies of `POST /runs`, in arrival order. */
  starts: Array<Record<string, any>>;
  /** When set, `POST /probe` answers this status instead of a verdict. */
  probeStatus?: number;
  /** Make `POST /probe` answer a verdict that discriminates (not flat). */
  verdict: Probe;
  /** Forget everything recorded so far. Called before every test, because the
   * server outlives tests (one URL for the API process) while the counts must
   * not: a search started by an earlier test is not this test's evidence. */
  reset: () => void;
};

/** Owned loopback stand-in for the Evolve sidecar. Readiness, the discrimination
 * probe and the run start are the three boundaries the API crosses; each is
 * answered with the shape the real service documents, and every body is kept so
 * a test can assert on what the API actually sent down (notably the sandbox
 * capability the goal carries). No candidate is ever executed here. */
export const test = base.extend<{}, { evolveStub: EvolveStub }>({
  evolveStub: [async ({}, use) => {
    const fixture: EvolveStub = {
      origin: "", seen: [], probes: [], starts: [],
      verdict: { baseline: 0.4, flat: false, label: "return value replaced with a constant", worsened: 0.1 },
      reset() { fixture.seen.length = 0; fixture.probes.length = 0; fixture.starts.length = 0; fixture.probeStatus = undefined; },
    };
    fixture.reset();
    const server = createServer(async (request, response) => {
      const json = (status: number, body: unknown) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
      const url = request.url ?? "";
      const method = request.method ?? "";
      fixture.seen.push(`${method} ${url}`);
      if (url === "/health") return json(200, { status: "healthy" });
      if (method === "POST" && /^\/runs\/[^/]+\/stop$/.test(url)) return json(200, {});
      let raw = ""; for await (const chunk of request) raw += chunk;
      const body = raw ? JSON.parse(raw) : {};
      if (method === "POST" && url === "/probe") {
        fixture.probes.push(body);
        if (fixture.probeStatus !== undefined) return json(fixture.probeStatus, { detail: { code: "probe_failed", message: "Owned probe refusal" } });
        return json(200, fixture.verdict);
      }
      if (method === "POST" && url === "/runs") {
        fixture.starts.push(body);
        const id = `owned-evolve-${fixture.starts.length}`;
        // The API reads `POST /runs` as an NDJSON event stream and keeps the run
        // `running` until a terminal event arrives. Two frames: the search opened
        // and then stopped cleanly, so a run created through this stub reaches a
        // terminal status the same way a real sidecar's does. Nothing executes.
        const frame = (sequence: number, event: Record<string, unknown>) =>
          JSON.stringify({ sequence, createdAt: new Date().toISOString(), event }) + "\n";
        response.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-cache" });
        response.end(frame(0, { type: "search_started", algorithm: body.algorithm ?? "puct", scorecardHash: body.scorecard_hash ?? "" })
          + frame(1, { type: "search_finished", status: "stopped", attempts: 0 }));
        return;
      }
      return json(404, { detail: "Owned Evolve stub has no such route" });
    });
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    fixture.origin = `http://127.0.0.1:${(server.address() as any).port}`;
    try { await use(fixture); } finally {
      server.closeAllConnections();
      await new Promise<void>(done => server.close(() => done()));
    }
  }, { scope: "worker" }],
  productEnvironment: [async ({ evolveStub }, use) => {
    await use({ SCIENCE_AGENT_EXECUTOR: "native", SCIENCE_AGENT_EVOLVE_UNISOLATED: "1", SCIENCE_AGENT_EVOLVE_URL: evolveStub.origin });
  }, { scope: "worker" }],
});
/** Evidence belongs to the test that produced it. The stub is a worker fixture
 * (its URL is baked into the API process), so its ledgers are cleared here
 * before every test rather than by restarting the server. */
base.beforeEach(async ({ evolveStub }) => { evolveStub.reset(); });

export { expect };
