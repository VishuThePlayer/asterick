/** Reads ASTERICK_<name> from the environment. */
export function readEnv(name: string, env: Record<string, string | undefined> = process.env): string | undefined {
  return env[`ASTERICK_${name}`];
}
