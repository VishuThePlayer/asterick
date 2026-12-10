import { describe, expect, it } from 'vitest';
import { appendUserMessage, contextWindow, forModel, forView, INTERRUPTED_NOTE, markInternal, type StoredMessage } from '../src/chat-transcript.js';

const user = (content: string): StoredMessage => ({ role: 'user', content });
const assistant = (content: string): StoredMessage => ({ role: 'assistant', content });

describe('chat transcript', () => {
  it('adds a new message and does not duplicate a retry', () => {
    const first = appendUserMessage([], 'find jobs');
    expect(first).toEqual([user('find jobs')]);
    expect(appendUserMessage(first, 'find jobs')).toEqual([user('find jobs')]);
  });

  it('keeps an unanswered message when a different one follows', () => {
    const result = appendUserMessage([user('find jobs')], 'draft a cover letter');
    expect(result).toEqual([user('find jobs'), assistant(INTERRUPTED_NOTE), user('draft a cover letter')]);
  });

  it('stores internal nudges but hides them from the screen and strips the flag for the model', () => {
    const stored = markInternal([user('hello'), assistant('I launched it'), user('[system check] Your last reply claims an action'), assistant('Correction')]);
    expect(stored[2]).toMatchObject({ internal: true });
    expect(forView(stored).map(message => message.content)).toEqual(['hello', 'I launched it', 'Correction']);
    expect(forModel(stored).every(message => !('internal' in message))).toBe(true);
    expect(forModel(stored)).toHaveLength(4);
  });

  it('an internal nudge at the end is not treated as an unanswered question', () => {
    const stored = markInternal([user('hello'), user('[system] retry the tool call')]);
    expect(appendUserMessage(stored, 'next').at(-2)).toMatchObject({ internal: true });
  });

  it('moves the model window forward in long chats without touching the transcript', () => {
    const transcript: StoredMessage[] = [];
    for (let turn = 0; turn < 30; turn++) transcript.push(user(`question ${turn}`), assistant(`answer ${turn}`));
    const window = contextWindow(transcript, 0);
    expect(transcript).toHaveLength(60);
    expect(window.start).toBeGreaterThan(0);
    expect(transcript[window.start]?.role).toBe('user');
    expect(transcript.length - window.start).toBeLessThanOrEqual(16);
    expect(window.toSummarise).toHaveLength(window.start);
    expect(contextWindow(transcript, window.start)).toEqual({ start: window.start, toSummarise: [] });
  });
});
