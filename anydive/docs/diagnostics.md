# Internal diagnostics

Code, pull requests and test binaries stay in the public code repository. The
separate private repository contains only its README and sanitized reports under
`diagnostics/<random-installation-uuid>/<sha256>.json.gz`. Its Actions are disabled.
No release or issue upload is used.

## Build configuration

Ordinary builds disable collection and uploads. Internal collection requires
`ANYDIVE_INTERNAL_BUILD=1`. Uploads additionally require all of:

```
ANYDIVE_DIAGNOSTICS_UPLOAD=1
ANYDIVE_DIAGNOSTICS_REPOSITORY=owner/private-log-repository
ANYDIVE_DIAGNOSTICS_REPOSITORY_ID=123456
```

These are **build-time** values, written into the package manifest, never tokens.
The macOS test workflow reads them from GitHub repository variables. Missing or
invalid settings fail closed. Runtime environment variables cannot enable the
feature. Packaging rejects uploads on unsupported platforms and verifies the
manifest. The official GitHub CLI 2.108.0 archive is SHA256 pinned per architecture,
its MIT license is included, and its binary is signed and verified with the app.
Builds without uploads contain no helper.

## Authorization and privacy

The user explicitly connects in General → Internal test diagnostics. Official
`gh auth login --web` performs the GitHub device flow, with a ten-minute timeout.
The UI displays only the one-time code; only the fixed GitHub device URL is opened.
GitHub CLI requests its standard `repo`, `read:org`, `gist` scopes; GitHub presents
these before authorization. Other testers need write access to the private log
repository. Access is never granted automatically by AnyDive.

CLI configuration is isolated in the app's private diagnostics directory. Ambient
tokens, host overrides, debugging flags, browser commands and Git configuration
overrides are removed from the helper's environment. CLI telemetry and update
checks are disabled. Credentials remain in the system keychain managed by GitHub
CLI, which can share entries with the user's own CLI. Plaintext fallback config is
rejected and removed, including leftovers detected on startup/request. Disconnect
removes only AnyDive's CLI configuration and local consent, without logging the
user's other GitHub CLI sessions out. Previously uploaded reports remain in Git
history. Revoking GitHub CLI authorization on GitHub affects other CLI clients too.

The client never accepts a renderer-supplied destination, token, URL, file path or
report body. Only the main settings frame can trigger diagnostic actions. Every
write is preceded by a fresh repository request that checks `private`, repository
ID, full name, write permission and archive/disabled state. The public code repo
cannot be a fallback. There is no GitHub API for an atomic privacy check and file
write, so administrators must keep the log repository private while testing.

Collection and upload both use an explicit field allowlist: operation stages,
permission states, fixed error kinds/codes, native Apple domains/codes, version,
architecture, OS version, timestamps and random installation/session IDs. No key,
transcript, audio, screenshot, URL, custom instruction, configuration file, window
title or arbitrary error message/stack is sent. Bundles are sanitized again when
loaded from the persistent outbox. Neither CLI output nor device codes enter the
diagnostic log.

For Apple streaming speech, `voice-segment` records recognizer start, local VAD
endpoint, `endAudio` dispatch, native final receipt and the correction settling
period separately. `voice-stop` captures the pending speech phase, processed
audio/VAD frame counts, silence duration, completed segment count and whether a
caption exists. Button, shortcut, settings and media-track stops have distinct
fixed reasons. These counters contain no audio or text. Older reports with only
`voice-caption` followed by `voice-stop` cannot distinguish a missed endpoint from
a delayed native final or identify which control stopped capture.

## Delivery and debugging

Ordinary changes coalesce for five minutes; error events coalesce for twenty
seconds. At most one report is attempted per minute. Failures back off up to
fifteen minutes. An outbox persists at most eight 512 KiB reports; it drops the
oldest on overflow. Each report is a snapshot of the bounded local logs, so later
snapshots can contain earlier events. The original logs rotate at three 256 KiB
files. The uploader runs only while the app runs; after a crash it resumes on the
next launch. Pause and consent survive restarts and are bound to the destination
repository ID. Changing that ID requires authorization again.

Content-addressed filenames make ambiguous network failures recoverable: before
writing, the app compares an existing file's Git blob SHA. It also reconciles
conflict responses. Identical snapshots produce no new commit. API calls are
serialized and bounded; cancellation prevents subsequent writes in that operation.
An HTTP write already accepted by GitHub cannot be recalled by pressing Pause.

For debugging, authenticate a developer's own GitHub CLI and read a report from
the private repository with the Contents API, base64-decode `content`, then gunzip
the JSON. Filter by the build tag, OS/architecture and event timestamps. Synthetic
verification records use `testOnly: true`; they are not reports from a tester's
Mac. Source and binaries remain in the public fork for future upstream PRs.

Tests cover destination/privacy failures, sanitization, bounded persistent queues,
offline retries, ambiguous successful writes, rate limiting, pause/disconnect,
cancelled authorization, production gating and renderer actions. Browser/fixture
tests do not replace real Mac Keychain/device-login or microphone verification.
