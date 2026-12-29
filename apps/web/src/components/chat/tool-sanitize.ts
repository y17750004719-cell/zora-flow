export function sanitizeToolText(value: string): string {
  return value
    .replace(
      /\b(?:Bearer\s+[^\s,;]+|sk-[\w-]{6,}|AIza[\w-]{20,})/gi,
      "[已隐藏]",
    )
    .replace(/\/(?:Users|home|Volumes|private|tmp)\/[^\s]*/g, "[已隐藏]")
    .replace(
      /([?&](?:token|api[_-]?key|secret|signature)=)[^&\s]+/gi,
      "$1[已隐藏]",
    );
}
