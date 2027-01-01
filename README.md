# FocusQueue

A personal task manager that runs on your computer. You type tasks or goals. It turns them into short, concrete cards, shows one at a time, and keeps a record of each day. Finished learning tasks come back for review.

## Start

Needs Node 22.18 or later (or 23.6 or later).

```bash
npm install
npm run doctor
npm run ui        # builds the interface and opens http://127.0.0.1:4310
```

After the first build, `npm start` is enough.

## Use

- **Capture.** Press `/` and type. `Finish slides by Friday 5pm for 45 minutes, high priority` sets the priority, deadline and estimate. A goal such as `Give me 12 systems to design, including Uber and Twitter` opens a draft plan instead.
- **Topics.** Type only a subject, such as `Distributed locking`, or paste a list with one per line. With Claude on, each becomes a sequence of 15 to 30 minute cards that goes straight into the queue. Repeats are recognized, and reviews and interview ordering apply as usual. If an everyday word is taken for a task, start with `learn`.
- **Steps.** Any task can have steps to tick off, grouped into Start, Do and Finish. Links in them are clickable, commands in backticks have a Copy button, and a bar shows how far you are. When a task has none, the card suggests small ones and asks for details such as a link or a folder. Use **Steps** on the card, or edit the task. Steps for a daily target are set once in Settings > Daily targets, and a routine keeps its steps from one day to the next.
- **Plan day.** The first visit of the day asks what fits. Choose how much time you have, adjust the suggested tasks, and start. Focus then offers only that plan. Urgent tasks and tasks due today join it, and everything else waits in the queue. You can skip it, or reopen it from **Plan day** at the top.
- **Categories.** Every category holds as many topics as you like, for example 20 under System design. Pull the ones you want into the queue, and put them back at any time. Focus only offers what is in the queue. Paste a list there to add topics without queueing them.
- **Focus.** One card, with the reason it was chosen. Shortcuts: `S` start or pause, `D` done, `L` not now, `B` blocked, `N` after the next task.
- **Queue.** Everything else, in order, and why anything is held back. Pick several and focus on only those.
- **Today.** What you finished, deferred and missed, with Markdown and CSV export.
- **Settings.** Areas, routines, interviews, daily targets, reading sources, Claude and backups.

The terminal has the same core: `npm run fq -- --help`.

## Claude planning (optional)

Everything except free-form planning works offline. System design exercises come from a local catalog of 12. To plan other goals with Claude, sign in, then turn it on in Settings > Claude:

```bash
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

Each request is billed to your Anthropic account. The default model, Claude Opus 5.6, needs 30-day data retention. If it declines a request, the API may retry with another Claude model.

You can also open this folder in Claude Code and use `/focusqueue`, which plans through your agent instead of the API.

## Your data

Tasks live in `data/focusqueue.db`, backups in `backups/`. Neither enters git, and neither is encrypted. The server answers only on `127.0.0.1`. See [DATA_CONTRACT.md](DATA_CONTRACT.md).

```bash
npm run backup
npm run restore -- <name>     # stop the server first
```

## Develop

```bash
npm run dev       # API on 4310, interface with reload on 4311
npm run check     # types, tests, build
```

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains the design, and [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md) maps each requirement test to its automated test.
