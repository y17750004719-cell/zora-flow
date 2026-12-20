export function readEnvWithFallback(
  source: NodeJS.ProcessEnv,
  primary: string,
  legacy: string,
): string | undefined {
  return source[primary] !== undefined ? source[primary] : source[legacy];
}
