# Mode: steps

Break one task into small steps, so progress shows after each one.

1. Run `node fq.mjs steps <id|current|daily:dsa> --json`. It gives the steps now, suggested ones, and the details they need (`asks`).
2. Show the user a proposed list. Adapt the suggestion to the task. Each step is one action of a few minutes, such as “Open the terminal” or “Run `claude`”.
3. Ask for what is missing, such as a link, a folder or where the result goes, in one message. Never invent these.
4. After they agree, save with `node fq.mjs steps <id> "<step>" ...`. This replaces the whole list, at most 30 steps. Put `Start: ` or `Finish: ` before a step to place it in that phase. Put commands in backticks, and quote the arguments with single quotes so the shell does not run them.

Use `daily:<target>` or `routine:<id>` to change the steps for every day.
