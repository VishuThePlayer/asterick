---
name: build-in-public
description: Turn one build episode or commit into an X post that a developer would share or answer.
when_to_use: Drafting from the build log, the build-in-public backlog, or a "what we shipped" note.
ability: x
version: 1
sources: content/build-in-public/backlog.json, docs/design/research/learning-from-x.md
---
Think like this before writing (written by Claude for the local model):

1. Find the one surprising fact. A build post works when it contains something the reader did not
   expect: a number that moved (427 to 656 tok/s), a bug with a twist (idle GPU, spinning UI), a
   decision that sounds wrong but worked (fewer threads made it faster). Lead with it.
2. Show the problem before the fix. "The model kept stopping. It was not heat." earns the next line.
   Never open with "I built", "Excited to share", "Day 12" or a list of features.
3. One episode, one post. If it needs three facts to make sense, pick the strongest one and drop the
   rest. The reader should be able to repeat the point to a friend in one sentence.
4. Use only the episode's facts. Do not add numbers, features, dates or claims that are not in the
   facts. If a detail is missing, leave it out; never estimate.
5. End on something answerable when it fits: a real question you would want answered ("has anyone
   run 32K on 12 GB without spilling?"), never bait ("thoughts?", "agree?").
6. Voice: lowercase is fine, short lines, plain words, a bit of dry humour. No hashtags, no emoji, no
   links in the post (a link goes in the first reply).
7. Sendable test: would another developer copy the link to a friend because it saves them an hour or
   a mistake? If not, find the lesson in the episode and say it plainly.

Shapes that work for build posts:
- the twist: "<symptom>. it was not <obvious cause>. it was <real cause>."
- the number: "<thing> went from <a> to <b>. the change: <one surprising move>."
- the rule learned: "<mistake>. so now <rule enforced in code>."
