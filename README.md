# PR #2330 / issue #2335 — before/after loading-page frames

Rendered with headless Chrome (`--headless=new --window-size=1200,760`) from the
real `application/src/loading.html` of each head, injecting the first `connect`
stage payload computed by the real `stageProgress` / `STAGE_TEXTS` of that head.
The `sdShell` bridge is stubbed to the value `loadingCopy()` returns; the rest of
the page script runs unchanged.

- `1-old-daily-win.png` — head b4eaec2a4, daily start, win32: 正在准备工作环境 / 首次… / 约还需 51 秒
- `2-old-first-win.png` — head b4eaec2a4, first run, win32: 正在准备工作环境 / 首次…杀毒软件 / 约还需 2 分钟
- `3-old-daily-mac.png` — head b4eaec2a4, daily start, darwin: 正在准备工作环境 / 首次…（macOS 内置） / 约还需 51 秒
- `4-new-daily-win.png` — head c11178a1c, daily start, win32 (lazy): 正在启动本地服务 / 正在拉起本地服务，通常十几秒… / 约还需 11 秒
- `5-new-first-win.png` — head c11178a1c, first run, win32: 正在准备工作环境 / 首次…杀毒软件 / 约还需 2 分钟
- `6-new-daily-mac.png` — head c11178a1c, daily start, darwin (non-lazy): 正在启动本地服务 / 进入工作台前需要等智能体集群就绪 / 约还需 36 秒
- `7-new-first-mac.png` — head c11178a1c, first run, darwin: 正在准备工作环境 / 首次…（macOS 内置） / 约还需 2 分钟
