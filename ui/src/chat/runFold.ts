import type { AgentEvent, ImageAsk } from "../api";
import { failureOfEvent, type TypedFailure } from "./parts/notes.ts";
import { applyEvent, type Part } from "./turns.ts";

/**
 * A run in flight. `user` is null when it continues the last reply rather than answering a new
 * message. `stored` turns true once a model has taken the request, which is when the server stores
 * the message: from then on the transcript has it. `before` is how many stored messages came before
 * the run, so the log is cut where it began: guessed at send, then said by the server's `started`
 * (a run sent here) or `attached` (a run joined mid-turn). `quietSince` is when it last said
 * anything. `token` tells this run from a later one on the same chat, so a stale stream never
 * writes into a newer card. `ended` is a finished run kept only for picture cards the transcript
 * does not hold yet.
 */
export type Live = {
  user: string | null;
  parts: Part[];
  error: string | null;
  /** The error's code and what it asks him to do, when the server typed it (sign in, start Comma, pick a model). */
  failure: TypedFailure | null;
  /** A drawing request: Try again draws it again rather than sending its prompt as a message. */
  drawing: ImageAsk | null;
  /** A Try again with no text: it has no question of its own, and its own Try again retries once more. */
  retry?: boolean;
  stored: boolean;
  before: number | null;
  quietSince: string;
  token: number;
  ended?: boolean;
};

/** When the event arrived, and whether it is one replayed on attaching (which does not reset the quiet). */
export type FoldAt = { now: string; replaying: boolean };

/** Folds one streamed event into the run: the whole of what an event does to the card, with no side effects. */
export function foldRun(run: Live, event: AgentEvent, at: FoldAt): Live {
  switch (event.type) {
    case "attached":
      return { ...run, user: event.user, parts: [], error: null, failure: null, stored: true, before: event.before, quietSince: event.quiet_since, ended: undefined };
    case "started":
      return run.before === event.before ? run : { ...run, before: event.before };
    case "caught_up":
      return run;
    case "error":
      return { ...run, quietSince: at.replaying ? run.quietSince : at.now, error: event.message, failure: failureOfEvent(event) };
    default:
      // Any event but an error means a model took the request, so the server has stored it.
      return { ...run, quietSince: at.replaying ? run.quietSince : at.now, stored: true, parts: applyEvent(run.parts, event) };
  }
}
