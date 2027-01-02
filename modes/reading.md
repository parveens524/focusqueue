# Mode: reading

One blog post a day joins the queue, newest first. The user decides what comes next. Posts are in the category Engineering blogs.

- `node fq.mjs reading` shows today's post, Up next and the newest posts with their IDs.
- `node fq.mjs reading queue <id>` adds another post to the queue, and `putback <task id>` returns it.
- `node fq.mjs reading next <id>` puts a post first. `reading today <id>` swaps today's post if it has not been started. `reading skip <id>` hides one. Reorder or skip only when the user asks.
- `node fq.mjs reading check` checks every blog's feed and turns on those that work. `reading refresh` fetches new posts.

Blogs and topics are in Settings > Categories > Engineering blogs, under Manage blogs. Some blogs, such as Uber, LinkedIn, Anthropic Engineering and the AWS Builders' Library, had no usable feed when checked in January 2027. For those, or any other article the user shares, run `node fq.mjs reading add <link> "Title"`. Do not summarize an article you have not read.
