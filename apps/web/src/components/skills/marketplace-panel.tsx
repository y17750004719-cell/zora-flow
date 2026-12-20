"use client";

import { AnimatePresence, motion } from "framer-motion";
import { Loader2, Package, Search } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import type { MarketplaceDetail, MarketplaceSkill } from "@zora/shared";

import { useToast } from "@/components/toast";
import {
  ApiApplicationError,
  getMarketplaceDetail,
  installMarketplaceSkill,
  searchMarketplace,
} from "@/lib/server-api";
import {
  MarketplaceDetailDialog,
  MarketplaceSkillCard,
  containerVariants,
} from "./marketplace-parts";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface MarketplacePanelProps {
  accessToken: () => string | undefined;
  onInstalled: () => Promise<void>;
}

// ---------------------------------------------------------------------------
// Debounce hook
// ---------------------------------------------------------------------------

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}

// ---------------------------------------------------------------------------
// MarketplacePanel
// ---------------------------------------------------------------------------

export function MarketplacePanel({
  accessToken,
  onInstalled,
}: MarketplacePanelProps) {
  const { success, error: showError } = useToast();

  // Search state
  const [query, setQuery] = useState("");
  const debouncedQuery = useDebouncedValue(query, 300);

  // Results state
  const [skills, setSkills] = useState<MarketplaceSkill[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);

  // Detail dialog state
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailSkill, setDetailSkill] = useState<MarketplaceDetail | null>(
    null,
  );

  // Prevent stale responses from overwriting newer queries
  const searchSeqRef = useRef(0);

  // ---------------------------------------------------------------------------
  // Search effect
  // ---------------------------------------------------------------------------

  useEffect(() => {
    const token = accessToken();
    if (!token) return;

    const trimmed = debouncedQuery.trim();
    if (!trimmed) {
      setSkills([]);
      setTotal(0);
      setSearched(false);
      return;
    }

    const seq = ++searchSeqRef.current;

    (async () => {
      setLoading(true);
      try {
        const result = await searchMarketplace(token, trimmed);
        // Only apply if this is still the latest search
        if (seq === searchSeqRef.current) {
          setSkills(result.skills);
          setTotal(result.total);
          setSearched(true);
        }
      } catch (err) {
        console.error("[marketplace] search failed:", err);
        if (seq === searchSeqRef.current) {
          setSkills([]);
          setTotal(0);
          setSearched(true);
        }
      } finally {
        if (seq === searchSeqRef.current) {
          setLoading(false);
        }
      }
    })();
  }, [debouncedQuery, accessToken]);

  // ---------------------------------------------------------------------------
  // Detail
  // ---------------------------------------------------------------------------

  const handleCardClick = useCallback(
    async (skill: MarketplaceSkill) => {
      const token = accessToken();
      if (!token) return;

      setDetailLoading(true);
      setDetailOpen(true);

      try {
        const detail = await getMarketplaceDetail(token, skill.packageName);
        setDetailSkill(detail);
      } catch (err) {
        console.error("[marketplace] detail fetch failed:", err);
        // Fallback: construct a minimal detail object from the list item
        setDetailSkill({
          ...skill,
          readme: "",
          versions: [skill.version],
          tarballUrl: "",
        });
      } finally {
        setDetailLoading(false);
      }
    },
    [accessToken],
  );

  // ---------------------------------------------------------------------------
  // Install
  // ---------------------------------------------------------------------------

  const handleInstall = useCallback(
    async (packageName: string) => {
      const token = accessToken();
      if (!token) return;

      try {
        await installMarketplaceSkill(token, packageName);
        setDetailOpen(false);
        success("技能已安装");
        await onInstalled();
      } catch (err) {
        const msg =
          err instanceof ApiApplicationError ? err.message : "安装失败，请重试";
        showError(msg);
        console.error("[marketplace] install failed:", err);
      }
    },
    [accessToken, onInstalled, success, showError],
  );

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  return (
    <div>
      {/* Search input */}
      <div className="relative mb-4 sm:mb-6 sm:max-w-md">
        <Search className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <input
          type="text"
          placeholder="搜索 skills.sh 市场..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="搜索市场技能"
          className="h-10 w-full rounded-lg border border-input bg-transparent pl-8 pr-3 text-sm outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-8"
        />
        {loading && (
          <Loader2 className="absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 animate-spin text-muted-foreground" />
        )}
      </div>

      {/* Empty state - not yet searched */}
      {!searched && !loading && (
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25 }}
          className="flex flex-col items-center justify-center py-20 text-center"
        >
          <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-muted">
            <Package className="size-5 text-muted-foreground" />
          </div>
          <p className="text-sm font-medium text-foreground">搜索社区技能</p>
          <p className="mt-1 text-xs text-muted-foreground">
            输入关键词搜索 skills.sh 上的社区技能包
          </p>
        </motion.div>
      )}

      {/* Empty state - no results */}
      {searched && skills.length === 0 && !loading && (
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25 }}
          className="flex flex-col items-center justify-center py-20 text-center"
        >
          <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-muted">
            <Search className="size-5 text-muted-foreground" />
          </div>
          <p className="text-sm font-medium text-foreground">
            未找到匹配的技能
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            尝试其他搜索关键词
          </p>
        </motion.div>
      )}

      {/* Results count */}
      {searched && skills.length > 0 && (
        <p className="mb-4 text-xs text-muted-foreground">
          找到 {total} 个技能
        </p>
      )}

      {/* Results grid */}
      {skills.length > 0 && (
        <motion.div
          variants={containerVariants}
          initial="hidden"
          animate="visible"
          className="grid grid-cols-1 gap-3 sm:gap-4 lg:grid-cols-2"
        >
          <AnimatePresence mode="popLayout">
            {skills.map((skill) => (
              <MarketplaceSkillCard
                key={skill.packageName}
                skill={skill}
                onClick={handleCardClick}
              />
            ))}
          </AnimatePresence>
        </motion.div>
      )}

      {/* Detail dialog */}
      <MarketplaceDetailDialog
        skill={detailSkill}
        open={detailOpen}
        onOpenChange={(open) => {
          setDetailOpen(open);
          if (!open) setDetailSkill(null);
        }}
        onInstall={handleInstall}
      />

      {/* Loading overlay for detail fetch */}
      {detailLoading && detailOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <Loader2 className="size-6 animate-spin text-muted-foreground" />
        </div>
      )}
    </div>
  );
}
