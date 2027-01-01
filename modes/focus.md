# Mode: focus

Work through the current card.

1. `node fq.mjs focus` shows the card and why it was chosen. Give the user that card only, with its steps, not the whole queue.
2. When they say so: `start`, `pause`, `skip`, `later 15m|1h|tomorrow`, or `done --notes "<what they produced>"`.
3. After `done`, report the next card from the output. If a review was finished, use `modes/review.md` for the outcome.

If they want to choose what to work on, `node fq.mjs topics "Area/Name"` lists what is kept in a category. `pull <id> ...` moves topics into the queue and `putback <id> ...` returns them. Move only the ones the user names.

If they ask why something is not showing, `node fq.mjs queue` gives the reason for every task.
