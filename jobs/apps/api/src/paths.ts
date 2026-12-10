import { resolve } from 'node:path';

/** Repo root = apps/api/src/../../.. ; everything user-owned lives under ./data (git-ignored). */
export const ROOT = resolve(import.meta.dirname, '..', '..', '..');
export const DATA_DIR = process.env.APPLYER_DATA_DIR ? resolve(process.env.APPLYER_DATA_DIR) : resolve(ROOT, 'data');
export const SKILLS_DIR = resolve(ROOT, 'skills');
export const MEMORY_DIR = resolve(DATA_DIR, 'memory');
export const RESUME_DIR = resolve(DATA_DIR, 'resume');

// Load the repo-level .env once (Node >= 21.7). Real env vars win over the file.
try { process.loadEnvFile(resolve(ROOT, '.env')); } catch { /* no .env: settings page or real env vars */ }
