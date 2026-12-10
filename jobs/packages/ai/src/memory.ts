import { mkdir, readFile, readdir, writeFile, appendFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * File-based memory, like CLAUDE.md:
 *  - <root>/MEMORY.md                 global: who the user is, preferences, standing rules
 *  - <root>/chats/<chatId>/MEMORY.md  per chat: decisions, leads, follow-ups for that thread
 * Plain markdown so the user can read and edit it.
 */
export class MemoryStore {
  constructor(private readonly root: string) {}

  private globalPath() { return join(this.root, 'MEMORY.md'); }
  private chatDir(chatId: string) {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(chatId)) throw new Error('Invalid chat id.');
    return join(this.root, 'chats', chatId);
  }
  private chatPath(chatId: string) { return join(this.chatDir(chatId), 'MEMORY.md'); }

  private async read(path: string): Promise<string> {
    try { return await readFile(path, 'utf8'); } catch { return ''; }
  }

  async readGlobal(): Promise<string> { return this.read(this.globalPath()); }
  async readChat(chatId: string): Promise<string> { return this.read(this.chatPath(chatId)); }

  async writeGlobal(content: string): Promise<void> { await mkdir(this.root, { recursive: true }); await writeFile(this.globalPath(), content, 'utf8'); }
  async writeChat(chatId: string, content: string): Promise<void> { await mkdir(this.chatDir(chatId), { recursive: true }); await writeFile(this.chatPath(chatId), content, 'utf8'); }

  /** Append one dated bullet. Returns the line written. */
  async remember(note: string, scope: 'global' | 'chat', chatId?: string): Promise<string> {
    const clean = note.replace(/\s+/g, ' ').trim().slice(0, 600);
    if (!clean) throw new Error('Empty memory note.');
    const line = `- ${new Date().toISOString().slice(0, 10)}: ${clean}\n`;
    if (scope === 'global') {
      await mkdir(this.root, { recursive: true });
      if (!(await this.readGlobal())) await writeFile(this.globalPath(), '# Global memory\n\nFacts and rules that apply to every chat.\n\n', 'utf8');
      await appendFile(this.globalPath(), line, 'utf8');
    } else {
      if (!chatId) throw new Error('chatId required for chat memory.');
      await mkdir(this.chatDir(chatId), { recursive: true });
      if (!(await this.readChat(chatId))) await writeFile(this.chatPath(chatId), '# Chat memory\n\n', 'utf8');
      await appendFile(this.chatPath(chatId), line, 'utf8');
    }
    return line.trim();
  }

  async listChats(): Promise<string[]> {
    try { return (await readdir(join(this.root, 'chats'), { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name); }
    catch { return []; }
  }
}
