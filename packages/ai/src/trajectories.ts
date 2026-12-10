import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { GroqMessage } from './groq.js';
import type { ToolDef } from './loop.js';
import { toFunctionTools } from './loop.js';

/**
 * Every finished agent run is appended to a JSONL file in OpenAI chat format
 * ({messages, tools}). Groq can't fine-tune for you (LoRA hosting is enterprise-only),
 * but this dataset is exactly what Unsloth / Axolotl / OpenAI-format trainers accept,
 * so you can LoRA-tune an open model later and serve it locally (Ollama) or elsewhere.
 * Only runs the user marks as good should be exported for training.
 */
export type Trajectory = {
  id: string;
  kind: 'chat' | 'browser_agent';
  outcome: 'success' | 'failure' | 'unknown';
  rating?: 'good' | 'bad';
  model: string;
  createdAt: string;
  system: string;
  messages: GroqMessage[];
  tools: ReturnType<typeof toFunctionTools>;
};

export class TrajectoryLog {
  /** Serializes file appends and rewrites so rating a run right after it stops never races with recording it. */
  private queue: Promise<void> = Promise.resolve();
  constructor(private readonly file: string) {}

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.catch(() => undefined).then(task);
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  async record(entry: Omit<Trajectory, 'tools' | 'createdAt'> & { tools: ToolDef[] }): Promise<void> {
    return this.serialize(async () => {
      await mkdir(dirname(this.file), { recursive: true });
      // Images are dropped: they bloat the file and most trainers for text models can't use them.
      const messages = entry.messages.map(message => message.role === 'user' && Array.isArray(message.content)
        ? { ...message, content: message.content.map(part => part.type === 'image_url' ? { type: 'text' as const, text: '[screenshot]' } : part) }
        : message);
      const row: Trajectory = { ...entry, messages, tools: toFunctionTools(entry.tools), createdAt: new Date().toISOString() };
      await appendFile(this.file, `${JSON.stringify(row)}\n`, 'utf8');
    });
  }

  async all(): Promise<Trajectory[]> {
    try { return (await readFile(this.file, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line) as Trajectory); }
    catch { return []; }
  }

  /** Rate a run (user feedback). Only 'good' runs are exported for fine-tuning. */
  async rate(id: string, rating: 'good' | 'bad', note?: string): Promise<boolean> {
    return this.serialize(async () => {
      const runs = await this.all();
      let found = false;
      for (const run of runs) if (run.id === id) { run.rating = rating; if (note) (run as Trajectory & { note?: string }).note = note.slice(0, 500); found = true; }
      if (!found) return false;
      const tmp = `${this.file}.tmp`;
      await writeFile(tmp, `${runs.map(run => JSON.stringify(run)).join('\n')}\n`, 'utf8');
      await rename(tmp, this.file);
      return true;
    });
  }

  async stats() {
    const runs = await this.all();
    return { total: runs.length, good: runs.filter(run => run.rating === 'good').length, bad: runs.filter(run => run.rating === 'bad').length, unrated: runs.filter(run => !run.rating).length };
  }

  /** Export rated-good runs as {messages:[system,...], tools} lines for fine-tuning. */
  async exportForTraining(): Promise<string> {
    const latest = new Map<string, Trajectory>();
    for (const run of await this.all()) latest.set(run.id, run);
    return [...latest.values()]
      .filter(run => run.rating === 'good')
      .map(run => JSON.stringify({ messages: [{ role: 'system', content: run.system }, ...run.messages], tools: run.tools }))
      .join('\n');
  }
}
