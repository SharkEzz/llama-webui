# Importing a tuning preset from a URL

Date: 2026-12-01. Issue #176, lot L3b (branch `feat/custom-presets`), task 8b of
`docs/superpowers/plans/2026-12-01-l3b-2-custom-presets.md`. Short design, approved by the owner in conversation.

## Intent

Share a preset by a link (a file on GitHub, a gist) without the community repository of L4. The
owner sets L4 aside: with few users, a curated repository would serve no one yet. A link is the lightest way to pass a
preset from one person to another.

## Goals and non-goals

- **Goal**: Import… offers two sources, _From a file…_ (Task 8, kept as it is) and _From a URL…_. A fetched preset is
  reviewed in the same dialog as a file and comes in as a **local copy**, exactly like an imported file.
- **Non-goals**: the URL is not stored; no "check for update", no diff, no provenance badge, no migration. No
  community index. A preset still makes no web request itself.
- **Anti-goal**: a preset reaching the list without its review, or without the allow-list. The server's import
  endpoint keeps the last word.

## Approaches

| Approach                                                               | Trade-off                                                                                                                                          |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The server fetches, the browser reviews, import as a file** (chosen) | A new endpoint and a small HTTP service; through the environment's proxy, offline in tests.                                                        |
| The browser fetches                                                    | No server code (raw GitHub links allow a cross-origin read), but a web request in the page, outside the server's proxy, offline switch and limits. |
| One endpoint that fetches and imports                                  | Skips the review the owner wants before a preset comes in.                                                                                         |

## Design

- **Allowed links** (the owner's call, for this first version): the raw address, pasted as is, of a GitHub file or a
  gist: `https:` on `raw.githubusercontent.com` or `gist.githubusercontent.com`, no user, no port. Nothing is
  rewritten: a `github.com/…/blob/…` page or a `gist.github.com` page is refused like any other address. The rule is
  `isPresetUrl` in the shared package, so the browser and the server refuse the same addresses, with the message
  `Invalid URL: expected a raw GitHub or gist link (https://raw.githubusercontent.com/… or
  https://gist.githubusercontent.com/…)`.
- **Endpoint** `POST /api/tuning/presets/fetch`, payload `{ url }` (an allowed link, 2048 characters at most), success
  `{ url, source }` (`url`: the address actually read, after redirects). Error `PresetFetchFailed` (502, a message
  naming the cause: the status answered, a redirect elsewhere, too long, not text, unreachable, no answer in 10 s). A
  refused address is the usual 400 `RequestInvalid`.
- **Service** `PresetFetch` (`app/server/presets/PresetFetch.ts`) on the model of `HfHttp`: its own agents, the proxy of
  the environment, `LLAMA_WEBUI_TEST_OFFLINE=1` failing every request. The fetch: 10 s in all, 3 redirects at most,
  each to an allowed link; no cookie, no token; reading stops past 262 144 bytes (refused as too long); a body that is
  not UTF-8 text (a NUL, an invalid byte) is refused.
- **Web**: Import… becomes a menu. _From a URL…_ opens a dialog with the address and **Fetch**; a failure shows its
  message under the field; a success opens the review of Task 8 with the URL in place of the file name, then
  `sourceOf` (empty, 65 536 characters) and the allow-list as for a file. Import calls the existing `importOne`
  endpoint (origin `file`, badge "imported").
- **Owner's calls**: a local copy, nothing stored; raw GitHub and gist links only, pasted as is, nothing rewritten.
  **My calls**: the 256 KiB byte cap sits above the 65 536-character limit so that a long UTF-8 source is judged by the
  same rule as a file; a redirect is followed only to another allowed link.

## Left to the builder

The names inside the service, how the body is capped (a stream cut, not a full read), the menu component (the
picker's existing menu components), the test fixtures.
