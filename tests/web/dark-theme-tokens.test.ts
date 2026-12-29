import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("dark theme tokens", () => {
  it("keeps neutral surfaces and foregrounds at the chosen levels", () => {
    const css = readFileSync("src/app/globals.css", "utf8");
    const dark = css.match(
      /\.dark \{\s*color-scheme: dark;([\s\S]*?)\n\}/,
    )?.[1];
    expect(dark).toBeDefined();
    for (const [name, value] of Object.entries({
      background: "0.178",
      sidebar: "0.200",
      card: "0.218",
      popover: "0.247",
      secondary: "0.252",
      muted: "0.256",
      "muted-foreground": "0.675",
      foreground: "0.95",
      "card-foreground": "0.95",
      "popover-foreground": "0.95",
      "secondary-foreground": "0.95",
      "sidebar-foreground": "0.95",
      "primary-foreground": "0.178",
      "success-foreground": "0.178",
      "warning-foreground": "0.178",
      "info-foreground": "0.178",
      "sidebar-primary-foreground": "0.178",
    }))
      expect(dark).toContain(`--${name}: oklch(${value} 0 0);`);
    for (const [name, value] of Object.entries({
      border: "9%",
      "sidebar-border": "9%",
      "border-light": "6%",
      "input-border": "20%",
    })) {
      expect(dark).toContain(`--${name}: oklch(1 0 0 / ${value});`);
    }
  });
});
