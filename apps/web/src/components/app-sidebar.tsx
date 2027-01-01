"use client";
import { PhotoCraftIcon } from "@/components/icons/photocraft-icon";
import { useDesignApps } from "@/lib/design-apps/design-apps-context";
import { usePhotoCraft } from "@/lib/photocraft/photocraft-context";

import { motion } from "framer-motion";
import { Settings2 } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { OpenPencilIcon } from "@/components/icons/open-pencil-icon";
import { ZoraLogo } from "@/components/icons/zora-logo";
import { ThemeToggleButton } from "@/components/theme-toggle-button";
import { useOpenPencil } from "@/lib/open-pencil/open-pencil-context";
import { cn } from "@/lib/utils";
import { Fragment } from "react";

// ---------------------------------------------------------------------------
// Nav item definitions
// ---------------------------------------------------------------------------

interface NavItem {
  href: string;
  label: string;
  /** SVG path `d` attribute */
  icon: string;
  /** viewBox dimensions (square), e.g. 20 -> "0 0 20 20" */
  viewBox: number;
}

const TOP_NAV_ITEMS: NavItem[] = [
  {
    href: "/home",
    label: "Home",
    viewBox: 20,
    icon: "M8.69 2.136a2 2 0 0 1 2.62 0l5.655 4.905A3 3 0 0 1 18 9.307v7.194a1.5 1.5 0 0 1-1.5 1.5h-3c-.777 0-1.415-.59-1.493-1.347L12 16.501v-5.188a.6.6 0 0 0-.48-.588l-.12-.011H8.6a.6.6 0 0 0-.6.6V16.5A1.5 1.5 0 0 1 6.5 18h-3A1.5 1.5 0 0 1 2 16.5V9.307c0-.815.332-1.593.915-2.157l.119-.11zm1.769.983a.7.7 0 0 0-.918 0L3.886 8.023A1.7 1.7 0 0 0 3.3 9.307v7.194c0 .11.09.2.2.2h3a.2.2 0 0 0 .2-.2v-5.188a1.9 1.9 0 0 1 1.9-1.9H11.4c1.05.001 1.9.851 1.9 1.9v5.188c0 .11.09.2.2.2h3a.2.2 0 0 0 .2-.2V9.307a1.7 1.7 0 0 0-.587-1.284z",
  },
  {
    href: "/projects",
    label: "Projects",
    viewBox: 20,
    icon: "M8.968 2.004c.69.038 1.337.361 1.782.895l1 1.201c.138.166.335.27.548.294l.092.006h3.087A2.523 2.523 0 0 1 18 6.923v8.554l-.013.258a2.524 2.524 0 0 1-2.252 2.252l-.258.013H4.522a2.524 2.524 0 0 1-2.51-2.265L2 15.477V4.522A2.523 2.523 0 0 1 4.522 2H8.83zM3.3 15.477c0 .675.547 1.223 1.222 1.223h10.955c.675 0 1.223-.548 1.223-1.223V9.4H3.3zM4.522 3.3c-.674 0-1.222.547-1.222 1.222V8.1h13.4V6.923c0-.675-.547-1.223-1.223-1.223H12.39a2.14 2.14 0 0 1-1.64-.768l-1-1.2A1.2 1.2 0 0 0 8.83 3.3z",
  },
  {
    href: "/skills",
    label: "Skills",
    viewBox: 24,
    icon: "M15.39 4.39a1 1 0 0 0 1.68-.474 2.5 2.5 0 1 1 3.014 3.015 1 1 0 0 0-.474 1.68l1.683 1.682a2.414 2.414 0 0 1 0 3.414L19.61 15.39a1 1 0 0 1-1.68-.474 2.5 2.5 0 1 0-3.014 3.015 1 1 0 0 1 .474 1.68l-1.683 1.682a2.414 2.414 0 0 1-3.414 0L8.61 19.61a1 1 0 0 0-1.68.474 2.5 2.5 0 1 1-3.014-3.015 1 1 0 0 0 .474-1.68l-1.683-1.682a2.414 2.414 0 0 1 0-3.414L4.39 8.61a1 1 0 0 1 1.68.474 2.5 2.5 0 1 0 3.014-3.015 1 1 0 0 1-.474-1.68l1.683-1.682a2.414 2.414 0 0 1 3.414 0z",
  },
];

const SETTINGS_ITEM: NavItem = {
  href: "/settings",
  label: "Settings",
  viewBox: 20,
  icon: "M10 1.667a5 5 0 0 1 2.525 9.313c3.355 1.035 5.844 4.047 6.03 7.37.013.22-.167.4-.388.4h-.5a.423.423 0 0 1-.414-.4C17.02 14.982 13.88 11.9 10 11.9s-7.02 3.082-7.252 6.45a.423.423 0 0 1-.414.4h-.501c-.22 0-.4-.18-.389-.4.187-3.323 2.675-6.333 6.029-7.369A5 5 0 0 1 10 1.667m0 1.3a3.7 3.7 0 1 0 .001 7.401A3.7 3.7 0 0 0 10 2.967",
};

// ---------------------------------------------------------------------------
// Reusable nav-button with active indicator
// Touch target: min 44px on mobile, 36px on desktop (md+)
// ---------------------------------------------------------------------------

function NavButton({
  item,
  active,
}: {
  item: NavItem;
  active: boolean;
}) {
  const vb = `0 0 ${item.viewBox} ${item.viewBox}`;

  return (
    <Link
      href={item.href}
      title={item.label}
      aria-label={item.label}
      aria-current={active ? "page" : undefined}
      className="relative flex h-11 w-11 items-center justify-center rounded-full md:h-9 md:w-9"
    >
      {/* Animated active background */}
      {active && (
        <motion.span
          layoutId="sidebar-active"
          className="absolute inset-0 rounded-full bg-accent/10 border-l-2 border-accent dark:border-primary dark:bg-accent"
          transition={{ type: "spring", stiffness: 350, damping: 30 }}
        />
      )}
      <motion.svg
        aria-hidden="true"
        viewBox={vb}
        fill="currentColor"
        xmlns="http://www.w3.org/2000/svg"
        className={cn(
          "relative h-5 w-5",
          active ? "text-foreground" : "text-muted-foreground",
        )}
        whileHover={{ scale: 1.15 }}
        whileTap={{ scale: 0.9 }}
        transition={{ type: "spring", stiffness: 400, damping: 17 }}
      >
        <path d={item.icon} />
      </motion.svg>
    </Link>
  );
}

// ---------------------------------------------------------------------------
// Mobile bottom bar (visible below md breakpoint)
// Each item has min 48px touch target for comfortable tapping.
// ---------------------------------------------------------------------------

function MobileBottomBar() {
  const pathname = usePathname();

  const isActive = (href: string) =>
    pathname === href ||
    pathname.startsWith(`${href}/`) ||
    (href === "/projects" && pathname === "/workflow");

  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-40 flex min-h-[calc(56px+env(safe-area-inset-bottom))] items-center justify-around border-t border-border bg-card/95 backdrop-blur-sm pb-[env(safe-area-inset-bottom)] md:hidden"
      aria-label="Main navigation"
    >
      {TOP_NAV_ITEMS.map((item) => {
        const active = isActive(item.href);
        const vb = `0 0 ${item.viewBox} ${item.viewBox}`;
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-label={item.label}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex min-h-[48px] min-w-[48px] flex-col items-center justify-center gap-0.5 px-2 py-1.5 transition-colors",
              active ? "text-foreground" : "text-muted-foreground",
            )}
          >
            <svg
              aria-hidden="true"
              viewBox={vb}
              fill="currentColor"
              xmlns="http://www.w3.org/2000/svg"
              className="h-5 w-5"
            >
              <path d={item.icon} />
            </svg>
            <span className="text-[10px] font-medium leading-none">
              {item.label}
            </span>
          </Link>
        );
      })}

      <OpenPencilNavButton />
      <PhotoCraftNavButton />
      <ThemeToggleButton />

      {/* Settings in bottom bar */}
      <Link
        href={SETTINGS_ITEM.href}
        aria-label={SETTINGS_ITEM.label}
        aria-current={isActive(SETTINGS_ITEM.href) ? "page" : undefined}
        className={cn(
          "flex min-h-[48px] min-w-[48px] flex-col items-center justify-center gap-0.5 px-2 py-1.5 transition-colors",
          isActive(SETTINGS_ITEM.href)
            ? "text-foreground"
            : "text-muted-foreground",
        )}
      >
        <svg
          aria-hidden="true"
          viewBox={`0 0 ${SETTINGS_ITEM.viewBox} ${SETTINGS_ITEM.viewBox}`}
          fill="currentColor"
          xmlns="http://www.w3.org/2000/svg"
          className="h-5 w-5"
        >
          <path d={SETTINGS_ITEM.icon} />
        </svg>
        <span className="text-[10px] font-medium leading-none">
          {SETTINGS_ITEM.label}
        </span>
      </Link>
    </nav>
  );
}

// ---------------------------------------------------------------------------
// AppSidebar (desktop: icon rail, mobile: bottom nav bar)
// ---------------------------------------------------------------------------

function PhotoCraftNavButton() {
  const editor = usePhotoCraft();
  const apps = useDesignApps();
  if (!editor || apps?.isEnabled("photocraft") === false) return null;
  const active = !!editor.session && !editor.session.entry.nodeId;
  return (
    <button
      type="button"
      title="PhotoCraft"
      aria-label="PhotoCraft"
      aria-pressed={active}
      className={cn(
        "relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-foreground/70 hover:bg-foreground/[0.055] hover:text-foreground focus-visible:outline focus-visible:outline-foreground/50 md:h-9 md:w-9",
        active && "bg-foreground/[0.08] text-foreground",
      )}
      onClick={() => void (active ? editor.close() : editor.open())}
    >
      <PhotoCraftIcon className="size-5" />
    </button>
  );
}

function OpenPencilNavButton() {
  const editor = useOpenPencil();
  const apps = useDesignApps();
  if (!editor || apps?.isEnabled("open-pencil") === false) return null;
  const standalone = editor.session?.kind !== "project-document";
  const visible =
    standalone && editor.status !== "idle" && editor.status !== "hidden-alive";
  const alive =
    standalone &&
    (editor.status === "open" || editor.status === "hidden-alive");
  return (
    <button
      type="button"
      title={alive ? "OpenPencil · 正在运行" : "OpenPencil"}
      aria-label="OpenPencil"
      aria-pressed={visible}
      className={cn(
        "relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-foreground/70 hover:bg-foreground/[0.055] hover:text-foreground focus-visible:outline focus-visible:outline-foreground/50 md:h-9 md:w-9",
        alive && "bg-foreground/[0.08] text-foreground",
      )}
      onClick={(event) => {
        if (visible) editor.hideOpenPencil();
        else {
          const button = event.currentTarget;
          void editor.openStandalone(() =>
            button.focus({ preventScroll: true }),
          );
        }
      }}
    >
      <OpenPencilIcon className="size-5" />
      {alive && (
        <span
          aria-hidden="true"
          className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-foreground/50"
        />
      )}
    </button>
  );
}

export function AppSidebar() {
  const pathname = usePathname();

  const isActive = (href: string) =>
    pathname === href ||
    pathname.startsWith(`${href}/`) ||
    (href === "/projects" && pathname === "/workflow");

  return (
    <>
      {/* Desktop sidebar rail -- hidden below md */}
      <aside
        aria-label="Sidebar"
        className="fixed inset-y-0 left-0 z-40 hidden w-[60px] flex-col items-center gap-1 overflow-y-auto border-r border-border bg-card py-3 dark:bg-sidebar md:flex [&>a]:shrink-0 [&>button]:shrink-0"
      >
        {/* Logo */}
        <Link
          href="/home"
          title="Zora"
          className="mb-1 flex h-9 w-9 items-center justify-center"
        >
          <motion.div
            whileHover={{ scale: 1.1, rotate: 8 }}
            whileTap={{ scale: 0.9 }}
            transition={{ type: "spring", stiffness: 400, damping: 17 }}
          >
            <ZoraLogo className="size-7 text-foreground" />
          </motion.div>
        </Link>

        {/* Top nav items */}
        {TOP_NAV_ITEMS.map((item) => (
          <Fragment key={item.href}>
            <NavButton item={item} active={isActive(item.href)} />
            {item.href === "/projects" && (
              <>
                <OpenPencilNavButton />
                <PhotoCraftNavButton />
              </>
            )}
          </Fragment>
        ))}

        {/* Spacer pushes bottom section down */}
        <div className="flex-1" />

        <Link
          href="/settings?tab=providers"
          title="Provider settings"
          aria-label="Provider settings"
          className="flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <Settings2 aria-hidden="true" className="h-5 w-5" />
        </Link>

        <ThemeToggleButton />

        {/* Settings / Profile */}
        <NavButton item={SETTINGS_ITEM} active={isActive(SETTINGS_ITEM.href)} />
      </aside>

      {/* Mobile bottom navigation bar */}
      <MobileBottomBar />
    </>
  );
}
