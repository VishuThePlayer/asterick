# To do: the viral playbook, turned into Asterick behaviour

Sources the user gave on 2026-12-12:
- Parker (@DotComParker), "The 6 rules of going viral on X" (X article, 2026-12-09, read through Comma). He cites X's published ranking code, github.com/xai-org/x-algorithm at commit b69f594. The weights below are his reading of that code; check the files before relying on a number.
- The viral-X scanner setup (damkit) and the densancar post, already summarised as "scanner scoring" in `todo-more-providers.md`.

## What the ranking rewards (per Parker's reading of the code)
- Positive weights on predicted actions: copy-link share 20; reply on an original post when viewer and author follow each other 20 (5 + 15); DM share 5; reply 5; quote 5; follow from the post 4; open a link 0.2; like 0.708. Bookmarks carry no weight.
- Negative: report -234, mute -58.8, "not interested" -55.72, block -31.2.
- Labels PROMOTES_REPLIES, PROMOTES_SHARES and PROMOTES_CLICKS drop those predicted signals from ranking for bait posts; NEGATIVE_SENTIMENT is pulled for top candidates.
- For You drops posts older than 48 h. Out-of-network posts are discounted. A new-author boost lifts posts under 200 impressions from authors under 50k followers in their first 2 h.
- No fixed link penalty found, but link posts tend to get less engagement: the post must work without the click.

## Changes, in order of value
1. **Outlier format library** (scanner scoring, already planned). From posts Comma already reads, flag those at 5x or more of their author's median views (20x and 20k for extreme). Store the post with a one-line "why it worked" (hook, length, layout, payoff), written by `relay:smart`. Drafting retrieves formats from this library next to the user's own top posts. Formats only, never words.
2. **Copy guard.** Reject a draft whose wording overlaps an outlier or a source post beyond a small n-gram threshold. X's Original Content Rewards exclude copied or substantially reproduced content.
3. **Hook check in the reviewer.** The first line must carry a specific number, a result, a useful payoff, "here's why" with the answer in the post, a scale reveal, fresh news plus what it means, or a warning about a mistake. Rank by that list.
4. **Bait list from X's own labels.** Add "tag a friend", "comment YES", "like if you agree", "you won't believe", "can you guess", asking for follows, and dunking on a group. These map to PROMOTES_* labels and the negative weights.
5. **Usefulness gate.** Each original teaches one thing, shares one shortcut or saves time. The reviewer names the one useful thing or rejects.
6. **Reply targeting.** Prefer replying under mutuals and accounts in his niche (the weight-20 case grows from real mutual relationships). Replies must add something; never "great post".
7. **Timing from his data.** Learn his audience's awake hours from `own_post_features` (posted hour vs views) and schedule autopilot posts there, with posts fresh enough to live inside the 48 h window.
8. **First-hour follow-up.** After an autopilot post goes live, surface the replies it gets in its first hour in X Manager so he can answer them (suggested answers, his press).
9. **Median, not average.** The learner and the X Manager report median views as the headline (already true in learner v2); show the outliers separately.

## The tension to keep in view
Parker's rule 3 is "use AI to find formats, then write it yourself": AI-written posts sound like everyone else's. The user's own data agrees: his hand-written posts have a median of 68 views, Asterick's drafts a median of 4. Autopilot posts are written by a model. So the voice work in learner v2 matters most, and the best use of Asterick may be research plus a draft the user rewrites. Measure it: compare autopilot posts with his own by median views after two weeks, and say plainly if autopilot loses.
