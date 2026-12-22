// Build before/after frames of the loading page for PR #2330 (issue #2335).
// Uses the real loading.html of each head and the real loading-stage.ts pure
// functions to compute the first pushed stage payload (stage "connect").
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const OUT = "D:/CodeFile/sd-issue2335/_verify/frames";
const OLD_HTML = join(OUT, "loading-old.html");
const NEW_HTML = "D:/CodeFile/sd-issue2335/sciencediscovery/application/src/loading.html";

const oldStage = await import("file:///D:/CodeFile/sd-issue2335/_verify/frames/loading-stage-old.ts");
const newStage = await import("file:///D:/CodeFile/sd-issue2335/sciencediscovery/application/src/loading-stage.ts");

function inject(html, sdShellJson, payload) {
  const stub = `<script>window.sdShell = ${sdShellJson};</script>`;
  let out = html.replace("<head>", "<head>\n" + stub);
  const push = `<script>
    window.__push && window.__push(${JSON.stringify(payload)});
    if (window.__sdFirstRun) { /* applied synchronously at parse time already */ }
  </script>`;
  out = out.replace("</body>", push + "\n</body>");
  return out;
}

function payloadFor(stageMod, stage, firstRun, lazyJw) {
  const p = stageMod.stageProgress(stage, firstRun, ...(stageMod === newStage ? [lazyJw] : []));
  return { stage, text: stageMod.STAGE_TEXTS[stage], current: p.current, total: p.total, estimateSec: p.estimateSec };
}

const oldHtml = readFileSync(OLD_HTML, "utf8");
const newHtml = readFileSync(NEW_HTML, "utf8");

const frames = [
  { name: "1-old-daily-win", html: oldHtml, sd: { platform: "win32", onLoadingStage: "FN" }, payload: payloadFor(oldStage, "connect", false, true), label: "BEFORE · daily (win32) · head b4eaec2a4" },
  { name: "2-old-first-win", html: oldHtml, sd: { platform: "win32", onLoadingStage: "FN" }, payload: payloadFor(oldStage, "connect", true, true), label: "BEFORE · first run (win32) · head b4eaec2a4" },
  { name: "3-old-daily-mac", html: oldHtml, sd: { platform: "darwin", onLoadingStage: "FN" }, payload: payloadFor(oldStage, "connect", false, true), label: "BEFORE · daily (darwin) · head b4eaec2a4" },
  { name: "4-new-daily-win", html: newHtml, sd: { platform: "win32", firstRun: { firstRun: false, copy: newStage.loadingCopy(false, "win32", true) }, onLoadingStage: "FN" }, payload: payloadFor(newStage, "connect", false, true), label: "AFTER · daily (win32, lazy) · head c11178a1c" },
  { name: "5-new-first-win", html: newHtml, sd: { platform: "win32", firstRun: { firstRun: true, copy: newStage.loadingCopy(true, "win32", true) }, onLoadingStage: "FN" }, payload: payloadFor(newStage, "connect", true, true), label: "AFTER · first run (win32) · head c11178a1c" },
  { name: "6-new-daily-mac", html: newHtml, sd: { platform: "darwin", firstRun: { firstRun: false, copy: newStage.loadingCopy(false, "darwin", false) }, onLoadingStage: "FN" }, payload: payloadFor(newStage, "connect", false, false), label: "AFTER · daily (darwin, non-lazy) · head c11178a1c" },
  { name: "7-new-first-mac", html: newHtml, sd: { platform: "darwin", firstRun: { firstRun: true, copy: newStage.loadingCopy(true, "darwin", false) }, onLoadingStage: "FN" }, payload: payloadFor(newStage, "connect", true, false), label: "AFTER · first run (darwin) · head c11178a1c" },
];

for (const f of frames) {
  const sd = JSON.stringify(f.sd).replace('"FN"', "function(cb){ window.__push = cb; }");
  // build sdShell literal with real function for onLoadingStage
  const sdLit = `{ platform: ${JSON.stringify(f.sd.platform)}, ${f.sd.firstRun ? "firstRun: " + JSON.stringify(f.sd.firstRun) + ", " : ""}onLoadingStage: function(cb){ window.__push = cb; } }`;
  writeFileSync(join(OUT, f.name + ".html"), inject(f.html, sdLit, f.payload), "utf8");
  console.log(f.name, JSON.stringify(f.payload));
}
