export function resetEnvForTests(
  overrides: Record<string, string | undefined>
): void {
  const env = process.env as Record<string, string | undefined>;
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
}

export function restoreEnv(saved: NodeJS.ProcessEnv): void {
  const env = process.env as Record<string, string | undefined>;
  for (const key of Object.keys(env)) {
    if (!(key in saved)) delete env[key];
  }
  for (const [key, value] of Object.entries(saved)) {
    env[key] = value;
  }
}
