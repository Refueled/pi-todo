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

## Why another todo list?

I didn't like what's out there. I'm an anti ohmypi kind of guy. I like my software to do as little as it can while delivering. I'm sure ohmypi bundles or your pi config has a killer todo list extension, but I know mine can get the job done while burning fewer tokens. That wins every time for me.

### Inspiration

I saw the one in antigravity actually works, and I thought it was neat and I knew I could land something bigger than its limitations. I tried pi-bolt and it came with a todo list tracker that absolutely sucked. The agent would create a 1 step todo list to wipe its own rear and then check it off as complete instead of skipping it for the oneshot.

The direction was clear, a task list that the agent knows to use only after synthesizing the proposal and building out a list of steps that are meant to serve as a way to achieve stateless context and be a stateful tool. It works across multiple compactions and the agent will literally chew through a 50+ step list across multiple hours on a stock pi install without stopping to report if you tell it to sod off. I'm not kidding, this single plugin made my agents start delivering without bull like /goal and "persistent" mode.

### The benefit

I don't like when my agents forget things. They come up with an amazing multi step proposal, and they'll even write another markdown sprawl doc detailing the work to be done. Then the part you've probably experienced happens

```text
> Building out step 1 of proposed plan.
> Proposal step 1 didn't land but it unearthed this
  smoking gun that we should track down next
> *Agent works for 30 more turns*
> *compacts a few times along the way*
> That landed and I've created projectplanxyz9000.md
  with new targets for the next slice that this fix unboxed.
```
You see the issue right? The multi-step proposal became a single step into a deviation and landed a different plan entirely. The previous plan will never be read again unless by accident and the agent will likely rediscover the need for those steps it forgot about in the future. Its dead simple. The nested task list keeps them on rails. They actually land a plan that sticks even if one part doesn't make it in the final cut.

Thanks for considering this for your workflow, its so unbelievably simple I'd bet you could one-shot port this plugin for any TUI harness.

## License and credits

[MIT](LICENSE). Based on [rpiv-todo by juicesharp](https://github.com/juicesharp/rpiv-mono/tree/7c669d0837cd08497dc34c53a7a17fdfa1a949ee/packages/rpiv-todo), including its tests and selected test helpers.
