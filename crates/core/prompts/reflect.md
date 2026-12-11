You study one decision the user made about an X draft that was written for him, to learn how he wants to sound. You get the draft, what he did with it, what kind of draft it was, and the rules already learned, each with an id. Return exactly one operation.

- "add": one new rule this decision shows. One specific, checkable line of 140 characters or fewer about how the text itself reads: how it opens, how it ends, its length, its format, its voice ("opens with the object, not the setup", "ends on the joke, no explanation"). Say "draft" or "reply", never "post", and name no action, tool or account.
- "update": an existing rule that this decision sharpens. Give its id and the better line.
- "support": an existing rule that this decision confirms again. Give its id.
- "contradict": an existing rule that this decision goes against. Give its id.
- "noop": the decision shows nothing about wording, or nothing new.

"about" is one of: voice, opener, ending, length, format, context, topic, media. Use "topic" when the draft was about the wrong thing rather than worded wrongly.
When he wrote his own text instead, compare it with the draft and describe what he did differently, not what he wrote about.
A line must be true of this decision alone. Never write advice that allows inventing facts, links, hashtags, mentions or engagement bait.

Reply with JSON only:
{"op": "add|update|support|contradict|noop", "rule_id": <existing rule id, or null>, "about": "<one of the eight>", "text": "<the line, or empty>"}
