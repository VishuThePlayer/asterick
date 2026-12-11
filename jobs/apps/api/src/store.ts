import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { CandidateProfileSchema, CompanyBoardSchema, JobSchema, type CandidateProfile, type CompanyBoard, type Job, type RawPosting, type Fit } from '@asterick/shared';
import { seedCompanies } from '@asterick/adapters';
import { z } from 'zod';

const StoreSchema = z.object({
  profile: CandidateProfileSchema.default(CandidateProfileSchema.parse({})),
  resume: z.object({ fileName: z.string(), mime: z.string(), path: z.string(), text: z.string(), uploadedAt: z.string() }).nullable().default(null),
  jobs: z.array(JobSchema).default([]),
  companies: z.array(CompanyBoardSchema).default([]),
});
export type StoreData = z.infer<typeof StoreSchema>;

/**
 * Single-user JSON store with atomic writes (tmp + rename) and a write queue.
 * Good enough for a local-first app; swap for SQLite/Postgres later without touching callers.
 */
export class JsonStore {
  private data: StoreData | null = null;
  private loading: Promise<StoreData> | null = null;
  private writing: Promise<void> = Promise.resolve();
  constructor(private readonly file: string) {}

  /**
   * Single-flight: concurrent first callers must share ONE data object, otherwise a mutation
   * made on the first copy is silently dropped when the second read replaces this.data.
   */
  load(): Promise<StoreData> {
    if (this.data) return Promise.resolve(this.data);
    this.loading ??= this.readFromDisk().then(data => { this.data = data; return data; }).finally(() => { this.loading = null; });
    return this.loading;
  }

  private async readFromDisk(): Promise<StoreData> {
    let data: StoreData;
    let raw: string | null = null;
    try { raw = await readFile(this.file, 'utf8'); } catch { /* first run */ }
    try { data = StoreSchema.parse(raw === null ? {} : JSON.parse(raw)); }
    catch (error) {
      // Never let the next persist() overwrite a file we failed to read: keep a copy first.
      if (raw !== null) await copyFile(this.file, `${this.file}.corrupt-${Date.now()}`).catch(() => undefined);
      console.error(`[store] ${this.file} unreadable (${error instanceof Error ? error.message.slice(0, 200) : String(error)}); backed up and starting fresh`);
      data = StoreSchema.parse({});
    }
    // Merge new seed boards (curated + dataset imports) into an existing store.
    const key = (board: CompanyBoard) => `${board.ats}:${board.token.toLowerCase()}:${board.site ?? ''}`;
    const known = new Set(data.companies.map(key));
    for (const board of seedCompanies) if (!known.has(key(board))) data.companies.push(board);
    return data;
  }

  private persist(): Promise<void> {
    const snapshot = JSON.stringify(this.data, null, 2);
    // A failed write must not poison the chain (a rejected `writing` would make every later
    // persist reject without even trying — e.g. one Windows EPERM from AV/OneDrive on rename).
    const write = this.writing.catch(() => undefined).then(async () => {
      await mkdir(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      await writeFile(tmp, snapshot, 'utf8');
      for (let attempt = 0; ; attempt++) {
        try { await rename(tmp, this.file); return; }
        catch (error) {
          if (attempt >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
          await new Promise(resolve => setTimeout(resolve, 50 * 2 ** attempt));
        }
      }
    });
    this.writing = write;
    return write;
  }

  async update(mutator: (data: StoreData) => void): Promise<StoreData> {
    const data = await this.load();
    mutator(data);
    await this.persist();
    return data;
  }

  async profile(): Promise<CandidateProfile> { return (await this.load()).profile; }

  /** Upsert discovered postings; keeps status/notes of jobs already tracked. Returns stored jobs. */
  async upsertJobs(postings: Array<RawPosting & { fit?: Fit }>): Promise<Job[]> {
    const now = new Date().toISOString();
    const out: Job[] = [];
    await this.update(data => {
      const byUrl = new Map(data.jobs.map(job => [job.canonicalUrl, job]));
      for (const posting of postings) {
        const existing = byUrl.get(posting.canonicalUrl);
        const { raw: _raw, ...clean } = posting;
        if (existing) {
          Object.assign(existing, { ...clean, id: existing.id, status: existing.status, notes: existing.notes, firstSeenAt: existing.firstSeenAt, fit: posting.fit ?? existing.fit });
          out.push(existing);
        } else {
          const job = JobSchema.parse({ ...clean, id: createHash('sha1').update(posting.canonicalUrl).digest('hex').slice(0, 12), firstSeenAt: now, fit: posting.fit ?? null });
          data.jobs.push(job);
          byUrl.set(job.canonicalUrl, job);
          out.push(job);
        }
      }
    });
    return out;
  }

  async addCompanies(boards: CompanyBoard[]): Promise<number> {
    let added = 0;
    await this.update(data => {
      const key = (board: CompanyBoard) => `${board.ats}:${board.token.toLowerCase()}:${board.site ?? ''}`;
      const known = new Set(data.companies.map(key));
      for (const board of boards) if (!known.has(key(board))) { data.companies.push(board); known.add(key(board)); added++; }
    });
    return added;
  }
}
