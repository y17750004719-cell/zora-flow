"use client";

import { Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { useEffect, useState } from "react";

import { cn } from "@/lib/utils";

export function ThemeToggleButton({
  expanded = false,
}: { expanded?: boolean }) {
  const { resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);

  // Keep server markup and the first client render identical.
  if (!mounted) {
    return <span aria-hidden="true" className="block size-11 md:size-9" />;
  }

  const isDark = resolvedTheme === "dark";
  const label = isDark ? "切换到日间模式" : "切换到夜间模式";
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => setTheme(isDark ? "light" : "dark")}
      className={cn(
        "flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline focus-visible:outline-foreground/40 md:size-9",
        expanded && "md:w-full md:justify-start md:gap-2.5 md:px-2",
      )}
    >
      {isDark ? (
        <Sun aria-hidden="true" className="size-5" />
      ) : (
        <Moon aria-hidden="true" className="size-5" />
      )}
      {expanded && <span className="truncate text-sm">{label}</span>}
    </button>
  );
}
