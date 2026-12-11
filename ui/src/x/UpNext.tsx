import { Score } from "../ui/Score";
import { bestScore, type StoryGroup } from "./stories";

type Props = { stories: StoryGroup[]; onPick: (offset: number) => void };

/** The next few stories, one line each: what is coming, and a way to jump. */
export function UpNext({ stories, onPick }: Props) {
  if (stories.length === 0) return null;
  return (
    <section className="up-next" aria-label="Up next">
      <h2 className="mono onx-label">Up next</h2>
      <ul>
        {stories.map((story, offset) => {
          const score = bestScore(story.drafts);
          const versions = story.drafts.length;
          return (
            <li key={story.key}>
              <button type="button" className="up-next-row" onClick={() => onPick(offset + 1)}>
                <span className="up-next-title">{story.title ?? story.drafts[0]?.text.split("\n")[0] ?? "Untitled story"}</span>
                {score !== null && <Score value={score} scale="draft" />}
                <span className="mono">{versions === 1 ? "1 version" : `${versions} versions`}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
