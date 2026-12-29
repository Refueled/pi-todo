# pi-todo

Track long-running work in [Pi](https://github.com/earendil-works/pi) and [Pi-Bolt](https://github.com/opensec-git/Pi-Bolt) with a live checklist above the editor. Your agent can break a goal into subtasks as it works, and you can see what’s done, what’s active, and what’s left.

```text
Todos (2/5)
├─ ◐ Speed up search [2/4]
│  ├─ ✓ Measure baseline latency
│  ├─ ◐ Reduce database calls [1/2]
│  │  ├─ ✓ Find duplicate queries
│  │  └─ ◐ Batch lookups
│  └─ ○ Compare p95 latency
└─ ○ Document results
```

Progress counts individual tasks, not their headings. In this example, finishing **Batch lookups** also completes **Reduce database calls**. If the agent reopens that task, both parent goals reflect the change.

## Install

Choose the command for your CLI. If another extension already provides the `todo` tool, disable or remove it first.

**Pi**

```sh
pi install git:github.com/Refueled/pi-todo
```

**Pi-Bolt**

```sh
pi-bolt install git:github.com/Refueled/pi-todo
```

Restart your session and run `/todos` to check that the extension loaded. The panel appears when the agent creates a plan.

## Try it

Ask the agent in plain language:

> Track the search performance work as a checklist. Measure the baseline, investigate duplicate queries, and compare p95 latency before and after. Add subtasks as you find them.

Or paste a Markdown list into your prompt:

```markdown
Track this plan and start with the active item:

- Speed up search
  - [x] Measure baseline latency
  - Reduce database calls
    - [x] Find duplicate queries
    - [~] Batch lookups
  - [ ] Compare p95 latency
- Document results
```

Indent items to nest them. Use `[ ]` for pending, `[~]` for in progress, and `[x]` for complete. Plain bullets start as pending. The agent can create the entire tree in one tool call and add more branches later.

## Working with a plan

- **See the full plan:** Run `/todos` to see every task, even those hidden to fit the terminal.
- **Make room:** Press `Alt+T` to collapse or expand the panel. When the agent finishes its response and all tasks are complete, the panel closes automatically.
- **Resume work:** Plans are saved in the session history and survive `/reload` and context compaction. Separate sessions have separate plans.

The default guidance encourages the agent to track meaningful milestones and skip routine one-off requests. You can ask it to use a checklist explicitly or [customize the guidance](docs/configuration.md#guidance).

## Configuration and reference

No configuration is required. To change the panel height, shortcut, or agent guidance, edit `~/.config/rpiv-todo/config.json`.

- [Configuration options and defaults](docs/configuration.md)
- [Panel behavior and keyboard controls](docs/overlay.md)
- [Tool reference: Markdown import, dependencies, and batch updates](docs/tool-schema.md)

## Development

With Node.js 22.22+ and npm, run these commands from the repository root:

```sh
npm ci --ignore-scripts --legacy-peer-deps
npm test
npm run typecheck
```

To try local changes in an isolated session, run `pi -ne -e ./index.ts --no-session` or `pi-bolt -ne -e ./index.ts --no-session`.

## License and credits

[MIT](LICENSE). Based on [rpiv-todo by juicesharp](https://github.com/juicesharp/rpiv-mono/tree/7c669d0837cd08497dc34c53a7a17fdfa1a949ee/packages/rpiv-todo), including its tests and selected test helpers.
