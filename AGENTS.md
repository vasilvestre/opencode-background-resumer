# AGENTS.md — maintainer instructions

Instructions for agents working in this repository.

## What this repo ships

One OpenCode v2 plugin: `@vasilvestre/opencode-background-resumer`.

It registers one session hook. On the `experimental.idle` event it checks the
`background` list of running items. While a subagent or image runs for the
session, it records the state and waits. On the next idle with an empty
`background`, it resumes the session once so the agent collects the results.

The plugin is one file, `index.js`, with no build step and one dependency: `@vasilvestre/opencode-plugin-kit`.

## Layout

| Path | Role |
| --- | --- |
| `index.js` | the plugin, and the only runtime file |
| `index.test.mjs` | tests, `node:test`, no dependency |
| `.github/workflows/ci.yml` | tests on pull request and push |
| `.github/workflows/release.yml` | publishes on version bump |
| `README.md` | public usage, behaviour, option, known limits |

## The event shape

The idle event is `{ sessionID, background }`. `background` is a list of running
items, each with a `kind` and a `sessionID`.

- `kind` is `subagent` or `image` for the work this plugin tracks.
- `sessionID` is the parent session that owns the running item, not the
  subagent's own child session. The plugin compares it to `event.sessionID`.

The resume primitive is `ctx.session.synthetic({ sessionID, text, metadata })`.

## Hard rules

- **Fail silent.** The handler is wrapped in `try` and `catch`, and the catch
  swallows. A throwing session hook breaks the session from going idle. Never
  remove the wrapper.
- **Only the kit dependency.** The plugin imports `@vasilvestre/opencode-plugin-kit`.
  Adding another package to a small plugin is a cost the user pays on every install.
- **One resume per background round.** `pending` flips to `false` on resume, so
  a session that got its nudge and stopped again is not re-nudged until it
  launches new background work.
- **Cap every resume.** A session gets `maxResumes` resumes (default 5). Keep
  the counter in `ctx.storage` under `background:<sessionID>`: an in-memory
  counter resets on every server restart.
- **Skip while `/goal` is active.** `/goal` stores its state under the storage
  key `session:<id>`, with a `status` field. Read it inside `try`/`catch`: the
  key is an internal detail, so a miss means the plugin runs.

## Before you commit

```bash
npm test
node --check index.js
```

Every change to `index.js` needs a test.

## Release

Published to npm. `.github/workflows/release.yml` publishes on every push to
`main` when the version in `package.json` is not on npm yet.

Bumping the version is the release decision:

```bash
npm version patch   # or minor, or major
git push --follow-tags
```

The workflow stops at "Skip when already published" when the version is
unchanged. It never invents a version. `ci.yml` runs the tests only.

The npm trusted publisher points at `vasilvestre/opencode-background-resumer`,
workflow `release.yml`.

## Commits

Imperative subject, 72 characters or fewer, no trailing period. Say what
changed and why, not how.
