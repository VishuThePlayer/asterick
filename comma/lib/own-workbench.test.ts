import { describe, expect, it } from 'vitest';
import { isOwnWorkbench } from './message-box';

describe('isOwnWorkbench', () => {
  it('lets only Asterick on this machine skip the message-box and send guards', () => {
    expect(isOwnWorkbench('http://127.0.0.1:8790/c/12')).toBe(true);
    expect(isOwnWorkbench('http://localhost:8790/')).toBe(true);
  });
  it('keeps every other site guarded', () => {
    for (const url of [
      'https://x.com/messages',
      'http://127.0.0.1:8791/',
      'https://127.0.0.1:8790/',
      'http://127.0.0.1.evil.com:8790/',
      'http://evil.com/?u=http://127.0.0.1:8790',
      'not a url',
    ]) expect(isOwnWorkbench(url)).toBe(false);
  });
});
