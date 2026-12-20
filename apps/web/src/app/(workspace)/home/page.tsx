"use client";

import type { ReadyAttachment } from "@/hooks/use-image-attachments";
import type {
  ImageGenerationPreference,
  ProjectSummary,
  VideoGenerationPreference,
} from "@zora/shared";
import { motion } from "framer-motion";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { DeleteProjectDialog } from "@/components/delete-project-dialog";
import { HomeDiscoveryGallery } from "@/components/home-discovery-gallery";
import { HomeExampleBrowser } from "@/components/home-example-browser";
import { HomePrompt, type HomePromptHandle } from "@/components/home-prompt";
import { ZoraLogo } from "@/components/icons/zora-logo";
import { LoadingScreen } from "@/components/loading-screen";
import { HomeProjectsSkeleton } from "@/components/skeletons/home-skeleton";
import { useCreateProject } from "@/hooks/use-create-project";
import { useDeleteProject } from "@/hooks/use-delete-project";
import { useImageAttachments } from "@/hooks/use-image-attachments";
import { useAuth } from "@/lib/auth-context";
import { loadHomeDiscoveryCategories } from "@/lib/home-discovery-library";
import type {
  HomeDiscoveryCategory,
  HomeDiscoverySelection,
} from "@/lib/home-discovery-seeds";
import { loadHomeExampleCategories } from "@/lib/home-example-library";
import type {
  HomeExampleCategory,
  HomeExampleSelection,
} from "@/lib/home-example-seeds";
import { fetchProjects } from "@/lib/server-api";
import { formatDate } from "@/lib/utils";
import { RefreshCw, Trash2, Workflow } from "lucide-react";

/** Maximum number of recent projects shown on the home page. */
const RECENT_PROJECTS_LIMIT = 4;

// ---------------------------------------------------------------------------
// Animation variants
// ---------------------------------------------------------------------------
const fadeUp = {
  hidden: { opacity: 0, y: 20 },
  visible: (i: number) => ({
    opacity: 1,
    y: 0,
    transition: {
      delay: i * 0.1,
      duration: 0.5,
      ease: [0.25, 0.46, 0.45, 0.94] as const,
    },
  }),
};

const cardStagger = {
  hidden: {},
  visible: { transition: { staggerChildren: 0.06, delayChildren: 0.1 } },
};

const cardItem = {
  hidden: { opacity: 0, y: 16, scale: 0.97 },
  visible: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: { duration: 0.4, ease: [0.25, 0.46, 0.45, 0.94] as const },
  },
};

// ---------------------------------------------------------------------------
// Home Page
// ---------------------------------------------------------------------------
export default function HomePage() {
  const { session } = useAuth();
  const hasSession = Boolean(session);
  const router = useRouter();

  const { create: createNewProject, creating } = useCreateProject();
  const handleDeleted = useCallback((id: string) => {
    setProjects((prev) => prev.filter((p) => p.id !== id));
  }, []);
  const { pendingId, deleting, requestDelete, confirmDelete, cancelDelete } =
    useDeleteProject({ onDeleted: handleDeleted });
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [homeDiscoveryCategories, setHomeDiscoveryCategories] = useState<
    HomeDiscoveryCategory[]
  >([]);
  const [homeExampleCategories, setHomeExampleCategories] = useState<
    HomeExampleCategory[]
  >([]);
  const [selectedExample, setSelectedExample] =
    useState<HomeExampleSelection | null>(null);

  const promptRef = useRef<HomePromptHandle>(null);

  // Ref pattern: avoid token changes cascading through dep arrays
  const accessTokenRef = useRef(session?.access_token);
  accessTokenRef.current = session?.access_token;

  // Image attachments for the home prompt.
  // No projectId yet — uploads go to the general bucket; the project is created on submit.
  const {
    attachments: imageAttachments,
    addFiles,
    removeAttachment,
    retryUpload,
    reorderAttachments,
    clearAll: clearAttachments,
    isUploading,
    readyAttachments,
  } = useImageAttachments(session?.access_token ?? "");
  const routerRef = useRef(router);
  routerRef.current = router;
  const hasInitialized = useRef(false);
  const projectsRequestId = useRef(0);

  const getToken = useCallback(() => accessTokenRef.current, []);

  // -----------------------------------------------------------------------
  // Load recent projects
  // -----------------------------------------------------------------------
  const loadProjects = useCallback(async () => {
    const token = getToken();
    if (!token) return;
    const requestId = ++projectsRequestId.current;
    setProjectsLoading(true);
    setProjectsError(null);
    try {
      const data = await fetchProjects(token);
      if (requestId === projectsRequestId.current)
        setProjects(data.projects.slice(0, RECENT_PROJECTS_LIMIT));
    } catch (err) {
      console.warn("[home] failed to load recent projects", err);
      if (requestId === projectsRequestId.current)
        setProjectsError("最近项目加载失败，请检查本地服务状态后重试。");
    } finally {
      if (requestId === projectsRequestId.current) setProjectsLoading(false);
    }
  }, [getToken]);

  useEffect(() => {
    if (!session?.access_token || hasInitialized.current) return;
    hasInitialized.current = true;
    void loadProjects();
  }, [loadProjects, session?.access_token]);

  useEffect(
    () => () => {
      projectsRequestId.current += 1;
      hasInitialized.current = false;
    },
    [],
  );

  useEffect(() => {
    if (!hasSession) {
      return;
    }

    let cancelled = false;

    void Promise.allSettled([
      loadHomeExampleCategories(),
      loadHomeDiscoveryCategories(),
    ]).then(([examples, discovery]) => {
      if (cancelled) return;

      if (examples.status === "fulfilled")
        setHomeExampleCategories(examples.value);
      else console.warn("[home] failed to load examples", examples.reason);

      if (discovery.status === "fulfilled")
        setHomeDiscoveryCategories(discovery.value);
      else console.warn("[home] failed to load discovery", discovery.reason);
    });

    return () => {
      cancelled = true;
    };
  }, [hasSession]);

  // -----------------------------------------------------------------------
  // Prompt submit → create project → navigate to canvas
  // -----------------------------------------------------------------------
  const handlePromptSubmit = useCallback(
    (
      prompt: string,
      attachments?: ReadyAttachment[],
      imageGenerationPreference?: ImageGenerationPreference,
      videoGenerationPreference?: VideoGenerationPreference,
      model?: string,
    ) => {
      setSelectedExample(null);
      clearAttachments();
      createNewProject({
        prompt,
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
        ...(imageGenerationPreference ? { imageGenerationPreference } : {}),
        ...(videoGenerationPreference ? { videoGenerationPreference } : {}),
        ...(model ? { model } : {}),
      });
    },
    [createNewProject, clearAttachments],
  );

  const handleExampleSelect = useCallback((selection: HomeExampleSelection) => {
    setSelectedExample(selection);
    promptRef.current?.fill(selection.prompt);
  }, []);

  const handleExampleClear = useCallback(() => {
    setSelectedExample(null);
  }, []);

  const handleDiscoverySelect = useCallback(
    (selection: HomeDiscoverySelection) => {
      createNewProject({ prompt: selection.prompt });
    },
    [createNewProject],
  );

  // -----------------------------------------------------------------------
  // Render
  // -----------------------------------------------------------------------
  if (creating) {
    return <LoadingScreen />;
  }

  return (
    <div className="flex h-full flex-col items-center overflow-auto px-4 py-8 sm:px-6 md:py-12 lg:py-16">
      {/* Hero */}
      <motion.div
        initial="hidden"
        animate="visible"
        className="flex w-full max-w-3xl flex-col items-center text-center"
      >
        {/* Logo + brand name */}
        <motion.div
          variants={fadeUp}
          custom={0}
          className="mb-3 flex items-center gap-2 md:mb-4"
        >
          <ZoraLogo className="size-7 text-foreground md:size-8" />
          <span className="text-lg font-semibold text-foreground md:text-xl">
            Zora
          </span>
        </motion.div>

        <motion.h1
          variants={fadeUp}
          custom={1}
          className="mb-1.5 text-xl font-bold text-foreground sm:text-2xl md:mb-2"
        >
          让创意设计更简单
        </motion.h1>
        <motion.p
          variants={fadeUp}
          custom={2}
          className="mb-6 text-sm text-muted-foreground sm:text-base md:mb-8"
        >
          你的 AI 设计助手，从想法到作品
        </motion.p>

        {/* Prompt input */}
        <motion.div variants={fadeUp} custom={3} className="w-full">
          <HomePrompt
            ref={promptRef}
            onSubmit={handlePromptSubmit}
            disabled={creating}
            attachments={imageAttachments}
            onAddFiles={addFiles}
            onRemoveAttachment={removeAttachment}
            onRetryAttachment={retryUpload}
            onReorderAttachments={reorderAttachments}
            isUploading={isUploading}
            readyAttachments={readyAttachments}
            selectedSeed={selectedExample}
            onClearSelectedSeed={handleExampleClear}
          />
        </motion.div>

        <motion.div variants={fadeUp} custom={4} className="w-full">
          <HomeExampleBrowser
            categories={homeExampleCategories}
            selectedExample={selectedExample}
            onExampleSelect={handleExampleSelect}
          />
        </motion.div>
      </motion.div>

      {/* Recent projects */}
      <div className="mt-8 w-full sm:mt-10 md:mt-14">
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.5, duration: 0.4, ease: "easeOut" }}
          className="mb-3 flex items-center justify-between md:mb-4"
        >
          <h2 className="text-base font-medium text-foreground sm:text-lg">
            最近项目
          </h2>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => void loadProjects()}
              disabled={projectsLoading}
              aria-label="刷新最近项目"
              className="inline-flex size-9 items-center justify-center rounded-md border border-border text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
            >
              <RefreshCw size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => void createNewProject()}
              disabled={creating}
              className="inline-flex min-h-9 items-center gap-2 rounded-md border border-border bg-card px-3 text-sm font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-50"
            >
              <Workflow size={16} aria-hidden="true" />
              新建项目
            </button>
            <Link
              href="/projects"
              className="flex min-h-9 items-center gap-1 px-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
            >
              查看全部
              <span className="flex h-6 w-6 -rotate-90 items-center justify-center">
                <svg
                  aria-hidden="true"
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 13 8"
                  className="h-[6px] w-[10px]"
                >
                  <path
                    stroke="currentColor"
                    d="m1 .657 5.657 5.657L12.314.657"
                  />
                </svg>
              </span>
            </Link>
          </div>
        </motion.div>

        {projectsError && !projectsLoading && (
          <div
            role="alert"
            className="mb-3 flex flex-wrap items-center gap-3 text-sm text-destructive"
          >
            <span>{projectsError}</span>
            <button
              type="button"
              onClick={() => void loadProjects()}
              className="font-medium underline underline-offset-4"
            >
              重试
            </button>
          </div>
        )}

        {projectsLoading ? (
          <HomeProjectsSkeleton />
        ) : (
          <motion.div
            variants={cardStagger}
            initial="hidden"
            animate="visible"
            className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5"
          >
            {/* New project card */}
            <motion.button
              variants={cardItem}
              whileHover={{ y: -4 }}
              whileTap={{ scale: 0.98 }}
              type="button"
              disabled={creating}
              onClick={() => createNewProject()}
              className="aspect-[286/208] cursor-pointer rounded-xl bg-card p-2 shadow-card transition-shadow duration-300 hover:shadow-md sm:rounded-2xl sm:p-3"
            >
              <div className="flex h-full w-full flex-col items-center justify-center gap-2 rounded-xl bg-muted sm:gap-3">
                <svg
                  aria-hidden="true"
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 14 14"
                  className="h-5 w-5 text-foreground sm:h-6 sm:w-6"
                >
                  <path
                    fill="currentColor"
                    fillRule="evenodd"
                    d="M6.417 2.917a.583.583 0 0 1 1.166 0v3.5h3.5a.583.583 0 0 1 0 1.166h-3.5v3.5a.583.583 0 1 1-1.166 0v-3.5h-3.5a.583.583 0 1 1 0-1.166h3.5z"
                    clipRule="evenodd"
                  />
                </svg>
                <span className="text-xs font-semibold text-foreground sm:text-sm">
                  新建项目
                </span>
              </div>
            </motion.button>

            {/* Project cards */}
            {projects.map((project) => (
              <motion.div
                key={project.id}
                variants={cardItem}
                whileHover={{ y: -4 }}
                className="group relative aspect-[286/208] cursor-pointer rounded-lg bg-card p-2 text-left shadow-card transition-shadow duration-300 hover:shadow-md sm:p-3"
                onClick={() =>
                  router.push(`/workflow?id=${project.primaryCanvas.id}`)
                }
              >
                {/* Trash icon -- hover reveal */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    requestDelete(project.id);
                  }}
                  aria-label={`Delete ${project.name}`}
                  className="absolute right-3 top-3 z-10 flex size-8 items-center justify-center rounded-[4px] bg-foreground/70 text-background opacity-0 transition-all duration-300 hover:bg-foreground/80 group-hover:opacity-100 sm:right-5 sm:top-5"
                >
                  <Trash2 size={14} />
                </button>
                {/* Thumbnail */}
                <div className="aspect-[395/227] w-full overflow-hidden rounded-lg bg-muted">
                  {
                    <img
                      src={project.thumbnailUrl ?? "/workflow-placeholder.png"}
                      alt=""
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                      loading="lazy"
                      onError={(e) => {
                        const image = e.currentTarget;
                        if (!image.src.endsWith("/workflow-placeholder.png"))
                          image.src = "/workflow-placeholder.png";
                      }}
                    />
                  }
                </div>
                {/* Info */}
                <div className="mt-2 flex items-center justify-between sm:mt-3">
                  <div className="truncate text-xs text-foreground sm:text-sm">
                    {project.name}
                  </div>
                </div>
                <div className="mt-0.5 text-[10px] text-muted-foreground sm:text-[11px]">
                  工作流 · 更新于 {formatDate(project.updatedAt)}
                </div>
              </motion.div>
            ))}
          </motion.div>
        )}
      </div>

      <HomeDiscoveryGallery
        categories={homeDiscoveryCategories}
        onCaseSelect={handleDiscoverySelect}
      />

      {/* Delete confirmation dialog */}
      <DeleteProjectDialog
        open={pendingId !== null}
        deleting={deleting}
        onConfirm={confirmDelete}
        onCancel={cancelDelete}
      />
    </div>
  );
}
