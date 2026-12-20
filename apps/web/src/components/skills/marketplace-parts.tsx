"use client";

import { motion } from "framer-motion";
import {
  ArrowDownToLine,
  Download,
  ExternalLink,
  Loader2,
  Package,
  User,
} from "lucide-react";
import { useCallback, useState } from "react";

import type { MarketplaceDetail, MarketplaceSkill } from "@zora/shared";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export const containerVariants = {
  hidden: {},
  visible: { transition: { staggerChildren: 0.04 } },
};

const cardVariants = {
  hidden: { opacity: 0, y: 12 },
  visible: { opacity: 1, y: 0 },
};

export function MarketplaceSkillCard({
  skill,
  onClick,
}: {
  skill: MarketplaceSkill;
  onClick: (skill: MarketplaceSkill) => void;
}) {
  const formattedDownloads =
    skill.downloads >= 1000
      ? `${(skill.downloads / 1000).toFixed(1)}k`
      : String(skill.downloads);

  return (
    <motion.div
      variants={cardVariants}
      layout
      whileHover={{ y: -2, boxShadow: "0 4px 12px rgba(0,0,0,0.06)" }}
      transition={{ type: "spring", stiffness: 400, damping: 25 }}
      onClick={() => onClick(skill)}
      className="group cursor-pointer rounded-xl border border-border bg-card p-4 transition-colors hover:bg-muted/50"
    >
      <div className="mb-2 flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted">
            <Package className="size-3.5 text-muted-foreground" />
          </div>
          <span className="truncate text-sm font-medium text-foreground">
            {skill.name}
          </span>
        </div>
        <span className="shrink-0 text-[11px] text-muted-foreground">
          v{skill.version}
        </span>
      </div>
      <p className="mb-3 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
        {skill.description}
      </p>
      <div className="border-t border-border" />
      <div className="mt-3 flex items-center justify-between">
        <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
          <User className="size-3" />
          {skill.author}
        </span>
        <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
          <Download className="size-3" />
          {formattedDownloads}
        </span>
      </div>
    </motion.div>
  );
}

export function MarketplaceDetailDialog({
  skill,
  open,
  onOpenChange,
  onInstall,
}: {
  skill: MarketplaceDetail | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onInstall: (packageName: string) => Promise<void>;
}) {
  const [installing, setInstalling] = useState(false);

  const handleInstall = useCallback(async () => {
    if (!skill) return;
    setInstalling(true);
    try {
      await onInstall(skill.packageName);
    } finally {
      setInstalling(false);
    }
  }, [skill, onInstall]);

  if (!skill) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {skill.name}
            <span className="text-[11px] font-normal text-muted-foreground">
              v{skill.version}
            </span>
          </DialogTitle>
          <DialogDescription>{skill.description}</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3 text-xs">
          <div className="space-y-0.5">
            <span className="text-muted-foreground">作者</span>
            <p className="font-medium text-foreground">{skill.author}</p>
          </div>
          {skill.license && (
            <div className="space-y-0.5">
              <span className="text-muted-foreground">许可证</span>
              <p className="font-medium text-foreground">{skill.license}</p>
            </div>
          )}
          <div className="space-y-0.5">
            <span className="text-muted-foreground">包名</span>
            <p className="font-mono font-medium text-foreground">
              {skill.packageName}
            </p>
          </div>
          {skill.homepage && (
            <div className="space-y-0.5">
              <span className="text-muted-foreground">主页</span>
              <a
                href={skill.homepage}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
                onClick={(event) => event.stopPropagation()}
              >
                链接
                <ExternalLink className="size-3" />
              </a>
            </div>
          )}
        </div>
        {skill.keywords.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {skill.keywords.map((keyword) => (
              <span
                key={keyword}
                className="rounded-md bg-muted px-2 py-0.5 text-[11px] text-muted-foreground"
              >
                {keyword}
              </span>
            ))}
          </div>
        )}
        {skill.readme && (
          <div className="space-y-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              README
            </span>
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-secondary p-3 font-mono text-xs leading-relaxed text-foreground">
              {skill.readme}
            </pre>
          </div>
        )}
        <DialogFooter>
          <Button size="sm" disabled={installing} onClick={handleInstall}>
            {installing ? (
              <>
                <Loader2 className="size-3.5 animate-spin" />
                安装中...
              </>
            ) : (
              <>
                <ArrowDownToLine className="size-3.5" />
                安装
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
