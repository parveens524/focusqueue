# Mode: plan

Turn topics or a goal into cards. You do the planning, so this needs no API key.

1. Run `node fq.mjs capture "<goal>" --as planning --json` and keep `captureId` as `<id>`.
2. If the goal is only about system design exercises, `node fq.mjs plan <id> catalog` may be enough. Go to step 6.
3. Run `node fq.mjs categories` for valid category paths. If the right one is missing, ask, then add it with `node fq.mjs category "Area/Name"`.
4. Write a JSON file in a temporary folder:

   ```json
   {
     "goal": "Backend interview practice",
     "questions": [],
     "tasks": [
       { "ref": "t1", "title": "Draw the reservation flow", "category": "Interview preparation/System design",
         "estimateMinutes": 30, "doneWhen": "The diagram shows where a room is locked", "priority": "high" },
       { "ref": "t2", "title": "Trace a payment timeout", "category": "Interview preparation/System design",
         "estimateMinutes": 15, "doneWhen": "Each retry has a stated outcome", "dependsOn": ["t1"] }
     ]
   }
   ```

   Respect the time budget, exclusions and count in the request. Keep each card at 30 minutes or less.
5. Run `node fq.mjs plan <id> import <file>`. Fix anything marked `!` and import again. Importing replaces the draft.
6. **Topics only** (a subject such as "Distributed locking", or a list): the user wants no questions and no forms. Give each topic one learning sequence of 5 to 8 cards: a real-world example, the mechanism, failure cases, a small implementation, an application to a real system, and an interview explanation. Use the exercise format from `node fq.mjs plan <id> --json` (`items` with `cards`), with the topic in `aliases`, so entering it again is recognized. Add missing categories, accept, and report what was added.
7. **Anything else:** show the draft and ask what to keep. Then run `node fq.mjs plan <id> accept --keys <a,b>`, or leave out `--keys` to take every item without a problem. Add `--keep` if they want the topics kept in their categories instead of queued.
