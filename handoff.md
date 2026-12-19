# Handoff: auto-generated captions fix

_Last updated: 2026-12-19_

## Problem
Videos with only auto-generated (ASR) English captions were summarized from the description, and the popup showed "No captions found: summarized from the description."

## Root cause
Track selection was never the issue: `extractVideo` already falls back to `kind: 'asr'` tracks. The real problem is that caption URLs from the web player response (`ytInitialPlayerResponse`) now contain `exp=xpe`. Without the player's proof-of-origin token (`pot`), YouTube answers them with **HTTP 200 and an empty body**. The old code called `.json()` on that body, which threw, and a silent `catch` turned the result into an empty transcript.

## Fix (in `background/service-worker.js`, `extractVideo`)
1. Try the web caption track as before, but treat an empty body as "no transcript" instead of throwing.
2. If the transcript is still empty, POST to `/youtubei/v1/player` as the **ANDROID** client (`20.10.38`), then the **IOS** client (`20.10.4`). Their caption URLs work without a PO token. (`youtube-transcript-api` uses the same approach.)
3. Parse the `fmt=json3` events into `[m:ss] text` lines, dropping empty ones.

## Verified
- Live test in a browser on `0PT5c1z3LL8` (ASR-only English): 639 lines and about 28K characters of transcript.
- `node --check` passes.

## Not yet verified
- An end-to-end run through the installed extension. Next step: reload it in `chrome://extensions` and summarize an ASR-only video.
- Videos with no English track. `pick` falls back to `tracks[0]`, which could be another language.

## Ruled out (don't retry)
- **`/youtubei/v1/get_transcript`** (the "Show transcript" panel's endpoint) returns `400 FAILED_PRECONDITION`, with or without client headers.
- **Reusing a `pot` token from the player's own timedtext request:** the token only works for the video it was issued for, and in this browser the player gets captions through the media stream (SABR), so there's often no timedtext request to reuse.
- **Other player clients:** TVHTML5_SIMPLY_EMBEDDED_PLAYER returns 403; WEB_EMBEDDED_PLAYER errors; MWEB is unplayable.
- **YouTube Data API `captions.download`:** only works for videos you own, and needs OAuth.

## Risk
The fix depends on undocumented YouTube behavior. If transcripts disappear again, check whether the ANDROID/IOS client versions need bumping or whether those clients now require a PO token.

## Repo state
Nothing committed. The uncommitted changes include this fix plus earlier, unrelated work in `manifest.json`, `popup/*` and the new `providers.js`.
