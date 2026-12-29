# Mode: daily

- `node fq.mjs today` prints today's record. Add `--date YYYY-MM-DD` for another day.
- `node fq.mjs export --from D --to D --format md|csv --out exports/<name>` writes a range.

Report completed, reviewed, deferred and missed work as separate counts. A review is not a completion. Daily targets are set in Settings > Daily targets. If a target has no definition, ask the user what it means; do not guess.
