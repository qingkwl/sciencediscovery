# PR #1877 review frames

Before/after frames for pull request #1877. Not part of the product tree: they are
review evidence, and the pull request body embeds them from a commit SHA so they
cannot change under it.

This commit is a child of `7e75b154`, the head under review, so the pinned SHA
proves both what the images contain and which tree they were rendered from. The
images are the only content: the tree here is the tree at `7e75b154` plus these
files, so `git diff 7e75b154 <this commit>` shows the frames and nothing else.

| File | What it shows |
| --- | --- |
| `desktop-zh-before.png` | zh-CN before: catch-all code, technical details show only the fixed string |
| `desktop-zh-after.png` | zh-CN after: `stream-dropped`, its Chinese sentence, the same raw text below |
| `desktop-en-before.png` | en before: same as zh-CN before, in English |
| `desktop-en-after.png` | en after: `stream-dropped`, its English sentence, the same raw text below |
| `toast-zh-before.png` | zh-CN before, web toast: the open panel shows only the fixed string |
| `toast-zh-after.png` | zh-CN after, web toast: the cause sentence above the raw text |
| `toast-en-before.png` | en before, web toast |
| `toast-en-after.png` | en after, web toast |

The desktop set is rendered with the repository's own `RunFailureCard` and
stylesheets (`tokens.css`, `design.css`, `conversation.css`), server-rendered to
HTML and captured with headless Chrome at 2x device scale, 768x430 viewport. The
web set uses `ToastViewport` inside `LocaleProvider` with its stylesheets, at
520x300.

The message in the frames is synthetic and carries the token shape this change
produces (`model stream network; gateway request chatcmpl-...`); the request id is
fabricated. Everything else on screen comes from the product's own dictionaries
and components.

The desktop frames were regenerated after the failure codes were renamed
(`stream-interrupted` → `stream-dropped`, `stream-invalid` → `stream-unreadable`),
because the earlier set still showed the old token and the old title.
