import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

export type Skill = { name: string; description: string; appliesTo: string[]; body: string };

/** Parse `---\nname: x\ndescription: y\napplies_to: a, b\n---\nbody` markdown skills. */
export function parseSkill(markdown: string, fallbackName: string): Skill {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  const meta: Record<string, string> = {};
  if (match?.[1]) for (const line of match[1].split(/\r?\n/)) {
    const index = line.indexOf(':');
    if (index > 0) meta[line.slice(0, index).trim().toLowerCase()] = line.slice(index + 1).trim();
  }
  return {
    name: meta.name || fallbackName,
    description: meta.description || '',
    appliesTo: (meta.applies_to ?? '').split(',').map(item => item.trim()).filter(Boolean),
    body: (match?.[2] ?? markdown).trim(),
  };
}

/**
 * Skills are markdown playbooks (like Claude's skills): only name + description go
 * into the system prompt; the agent calls load_skill to read the full body when needed.
 * That progressive disclosure keeps every request small on Groq's tight token budget.
 */
export class SkillLibrary {
  private cache: Skill[] | null = null;
  constructor(private readonly dir: string) {}

  async all(): Promise<Skill[]> {
    if (this.cache) return this.cache;
    let files: string[] = [];
    try { files = (await readdir(this.dir)).filter(file => file.endsWith('.md')); } catch { files = []; }
    this.cache = await Promise.all(files.sort().map(async file => parseSkill(await readFile(join(this.dir, file), 'utf8'), file.replace(/\.md$/, ''))));
    return this.cache;
  }

  async index(host?: string): Promise<string> {
    const all = await this.all();
    const skills = host ? all.filter(skill => !skill.appliesTo.length || skill.appliesTo.some(pattern => host.endsWith(pattern))) : all;
    return skills.map(skill => `- ${skill.name}: ${skill.description}`).join('\n');
  }

  async get(name: string): Promise<Skill | undefined> { return (await this.all()).find(skill => skill.name === name); }

  /** Skills whose applies_to matches a hostname, so the agent gets site tips automatically. */
  async forHost(host: string): Promise<Skill[]> {
    return (await this.all()).filter(skill => skill.appliesTo.some(pattern => host.endsWith(pattern)));
  }
}
