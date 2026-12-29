# pi-todo

A standalone Pi and Pi-Bolt extension for long-running goals. Create a plan with one Markdown list, expand it as you learn more, and see progress above the editor. The default guidance skips routine requests like “commit and push”.

## Install and update

Remove any other provider of the `todo` tool first. Install from the default branch, without a pinned ref:

```sh
pi-bolt install git:github.com/Refueled/pi-todo
```

Start a new session and run `/todos`. Press `Ctrl+Shift+T` to collapse or expand the panel.

```sh
# Update just this extension
pi-bolt update git:github.com/Refueled/pi-todo

# Or update all extensions and Pi-Bolt together
pi-bolt update --all
```

On Pi-Bolt versions where bare `update` targets only the host, use `--all` to fetch extensions before a custom rebuild. The managed Git checkout is separate from your development clone.

## Verify or migrate an install

`pi-bolt list` should show exactly one todo provider: `git:github.com/Refueled/pi-todo`. If it still shows a local `rpiv-mono/packages/rpiv-todo` path or `npm:opensec-pi-todo`, remove that source using `pi-bolt remove <source>`. Removing the local path unregisters it; it does not delete your working tree. Restart Pi-Bolt after changing a compiled extension, then run `/todos`.

Commit and push changes from your development clone, not the checkout under the agent's `git` directory. Pi-Bolt manages that checkout and may clean local edits during an update.

## One-call plans

Ask the agent to track a project, or give it a checklist. The tool accepts:

```js
todo({ action: 'create', markdown: `- Improve latency
  - [x] Measure baseline
  - [~] Reduce allocations
  - [ ] Compare p95
- Document results` })
```

Parents follow their children automatically. Progress counts leaves, not headings. Add a subtree to an existing goal with `parentId` and `markdown`. Complete one milestone and start another in a single atomic update:

```js
todo({ action: 'update', updates: [
  { id: 3, status: 'completed' },
  { id: 4, status: 'in_progress' }
] })
```

Reopen a leaf after a regression. Keep the baseline, best result and next experiment in the goal's `description`; `get` retrieves it after compaction. Plans are stored in session history, not a shared task database.

- [Tool schema and Markdown syntax](docs/tool-schema.md)
- [Configuration](docs/configuration.md) — retains `~/.config/rpiv-todo/config.json` for compatibility
- [Overlay and `/todos`](docs/overlay.md)

## Development

Use Node 22.22+ and npm from the repo root:

```sh
npm ci --ignore-scripts --legacy-peer-deps
npm test
npm run typecheck
pi-bolt -ne -e ./index.ts --no-session
```

No monorepo checkout is required. The host provides Pi APIs. The only direct production dependency is the `@juicesharp/rpiv-config` configuration library; the optional localization integration is not required to run.

## Attribution

Based on [juicesharp's rpiv-todo](https://github.com/juicesharp/rpiv-mono/tree/7c669d08/packages/rpiv-todo), including its tests and selected test helpers. Extracted from [Refueled's goal-tree branch](https://github.com/Refueled/rpiv-mono/tree/9a7d7e5117965ad3bd6d766b772a3c3eee0b9c16/packages/rpiv-todo). [MIT license](LICENSE).
