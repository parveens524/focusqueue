# Mode: review

Practice recall before showing notes.

1. `node fq.mjs reviews` lists each series. A due review can be worked on once it is the current card in `node fq.mjs focus`.
2. Ask the review question. Do not show or hint at the saved notes yet.
3. After they answer, compare it with the notes in `node fq.mjs focus --json` (`current.review.sourceNotes`). Say what was missing.
4. Ask how it went and record their choice: `node fq.mjs done --outcome recalled|helped|failed`. Only `recalled` moves the series forward.
