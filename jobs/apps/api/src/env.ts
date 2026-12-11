/**
 * Reads ASTERICK_<name>. The old APPLYER_<name> is still honoured for one release, with a warning,
 * so a launcher or a shell profile that sets it keeps working.
 */
export function readEnv(name: string, env: Record<string, string | undefined> = process.env): string | undefined {
  const current = env[`ASTERICK_${name}`];
  if (current !== undefined) return current;
  const old = env[`APPLYER_${name}`];
  if (old !== undefined) console.warn(`[asterick] APPLYER_${name} is deprecated and will stop working next release. Rename it to ASTERICK_${name}.`);
  return old;
}
