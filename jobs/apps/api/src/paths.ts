import { resolve } from 'node:path';
import { readEnv } from './env.js';

/** Repo root = apps/api/src/../../.. ; everything user-owned lives under ./data (git-ignored). */
const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const dataDir = readEnv('DATA_DIR');
export const DATA_DIR = dataDir ? resolve(dataDir) : resolve(ROOT, 'data');
export const SKILLS_DIR = resolve(ROOT, 'skills');
export const MEMORY_DIR = resolve(DATA_DIR, 'memory');
export const RESUME_DIR = resolve(DATA_DIR, 'resume');

// Load the repo-level .env once (Node >= 21.7). Real env vars win over the file.
try { process.loadEnvFile(resolve(ROOT, '.env')); } catch { /* no .env: settings page or real env vars */ }
