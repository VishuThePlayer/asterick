import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

type Sealed = { iv: string; tag: string; data: string };
type VaultFile = Record<string, { username: Sealed; password: Sealed; savedAt: string }>;

/**
 * Local credential vault: AES-256-GCM, key from VAULT_KEY (64 hex chars) or a key file
 * generated on first use in the data dir. Secrets are only decrypted to hand to the
 * extension for a single form fill — never logged, never sent to an LLM.
 */
export class CredentialVault {
  private key: Promise<Buffer> | null = null;
  constructor(private readonly dir: string, private readonly envKey?: string) {}

  private file() { return join(this.dir, 'vault.json'); }

  /** Memoised promise: two concurrent first calls must not each generate (and save) a different key. */
  private getKey(): Promise<Buffer> {
    this.key ??= this.loadKey().catch(error => { this.key = null; throw error; });
    return this.key;
  }

  private async loadKey(): Promise<Buffer> {
    if (this.envKey && /^[0-9a-f]{64}$/i.test(this.envKey)) return Buffer.from(this.envKey, 'hex');
    const keyFile = join(this.dir, '.vault-key');
    let existing: string | null = null;
    try { existing = (await readFile(keyFile, 'utf8')).trim(); } catch { /* first use */ }
    if (existing !== null) {
      // Never silently replace an unreadable key: that would make every saved secret undecryptable.
      if (!/^[0-9a-f]{64}$/i.test(existing)) throw new Error('Vault key file is corrupt; refusing to replace it.');
      return Buffer.from(existing, 'hex');
    }
    const key = randomBytes(32);
    await mkdir(dirname(keyFile), { recursive: true });
    await writeFile(keyFile, key.toString('hex'), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    return key;
  }

  private async seal(plain: string): Promise<Sealed> {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', await this.getKey(), iv);
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
  }

  private async open(sealed: Sealed): Promise<string> {
    const decipher = createDecipheriv('aes-256-gcm', await this.getKey(), Buffer.from(sealed.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]).toString('utf8');
  }

  private async readAll(): Promise<VaultFile> {
    let raw: string;
    try { raw = await readFile(this.file(), 'utf8'); } catch { return {}; }
    // A corrupt file must not read as "empty" — the next save() would wipe every credential.
    try { return JSON.parse(raw) as VaultFile; } catch { throw new Error('Vault file is corrupt; not modifying it.'); }
  }

  /**
   * Credentials match on exact host, then on a saved *parent* domain (a login saved for
   * example.com serves jobs.example.com). Never the reverse: asking for "myworkdayjobs.com"
   * must not hand out the login saved for acme.wd5.myworkdayjobs.com.
   */
  async get(host: string): Promise<{ username: string; password: string } | null> {
    const all = await this.readAll();
    const key = host.toLowerCase();
    const entry = all[key] ?? Object.entries(all).find(([saved]) => saved.includes('.') && key.endsWith(`.${saved}`))?.[1];
    if (!entry) return null;
    return { username: await this.open(entry.username), password: await this.open(entry.password) };
  }

  async save(host: string, username: string, password: string): Promise<void> {
    const all = await this.readAll();
    all[host.toLowerCase()] = { username: await this.seal(username), password: await this.seal(password), savedAt: new Date().toISOString() };
    await mkdir(this.dir, { recursive: true });
    await writeFile(this.file(), JSON.stringify(all, null, 2), { encoding: 'utf8', mode: 0o600 });
  }

  /** Hosts only — never values. */
  async list(): Promise<Array<{ host: string; savedAt: string }>> {
    return Object.entries(await this.readAll()).map(([host, entry]) => ({ host, savedAt: entry.savedAt }));
  }

  async remove(host: string): Promise<boolean> {
    const all = await this.readAll();
    if (!all[host.toLowerCase()]) return false;
    delete all[host.toLowerCase()];
    await writeFile(this.file(), JSON.stringify(all, null, 2), { encoding: 'utf8', mode: 0o600 });
    return true;
  }
}
