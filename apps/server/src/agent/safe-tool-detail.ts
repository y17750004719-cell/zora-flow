import { redactMediaDetailText } from "@zora/shared";

export function safeToolDetail(value: string) {
  return redactMediaDetailText(
    value.replace(
      /(--(?:api[-_]?key|(?:access[-_]?)?token|secret|password|authorization)\s+)(?:"[^"]*"|'[^']*'|\S+)/gi,
      "$1[已隐藏]",
    ),
  )
    .replace(/(?:\/(?:Users|home|private|tmp|var)\/)[^\s"'<>]+/g, "[已隐藏]")
    .slice(0, 500);
}
