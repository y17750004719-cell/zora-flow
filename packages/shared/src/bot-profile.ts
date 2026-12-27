import { z } from "zod";
import {
  DEFAULT_AGENT_AVATAR_CONFIG,
  agentAvatarConfigSchema,
} from "./agent-avatar.js";

/** 预算与安全常量（前后端共享单一真源） */
export const BOT_BUDGET = {
  SOUL_MAX_BYTES: 4 * 1024, // SOUL.md 注入与保存硬预算 4KB
  MEMORY_MAX_ITEMS_PER_SCOPE: 40, // 全局/项目 MEMORY.md 各最多 40 条索引
  MEMORY_ITEM_MAX_CHARS: 280, // 单条记忆索引最大字符数（长规范应写进主题文件）
  TOPIC_MAX_BYTES: 16 * 1024, // 单个 memory/<topic>.md 最大 16KB
  TOPIC_MAX_FILES: 32, // 最多 32 个主题文件
  VISUAL_ANCHORS_MAX_ITEMS: 8, // 单画布最多钉选 8 张视觉锚点
  HISTORY_MAX_SNAPSHOTS: 50, // history/ 最多保留 50 份有界快照
  CUSTOM_AVATAR_MAX_BYTES: 2 * 1024 * 1024, // 上传原图上限 2MB（服务端压缩为 256px WebP）
  TIDY_UP_MAX_LOSS_RATIO: 0.25, // 单次 Tidy-Up 最多淘汰/合并 25% 现有条数（至少 1 条）
} as const;

export const BOT_TOPIC_SLUG_REGEX = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const BOT_RESERVED_TOPICS = new Set(["archive", "index"]);
export const BOT_MEMORY_ID_REGEX = /^mem_[a-z0-9]{8,16}$/;
export const BOT_CANVAS_ID_REGEX = /^[A-Za-z0-9_-]{1,128}$/;

export const BOT_MEMORY_SCOPES = ["global", "project"] as const;
export const botMemoryScopeSchema = z.enum(BOT_MEMORY_SCOPES);
export type BotMemoryScope = z.infer<typeof botMemoryScopeSchema>;

export const BOT_MEMORY_CATEGORIES = [
  "aesthetic", // 审美偏好
  "image_rule", // 生图规则
  "workflow", // 工作习惯
  "fact", // 通用事实
] as const;
export const botMemoryCategorySchema = z.enum(BOT_MEMORY_CATEGORIES);
export type BotMemoryCategory = z.infer<typeof botMemoryCategorySchema>;

export const BOT_MEMORY_CATEGORY_LABELS: Record<BotMemoryCategory, string> = {
  aesthetic: "审美偏好",
  image_rule: "生图规则",
  workflow: "工作习惯",
  fact: "通用事实",
};

export const BOT_MEMORY_SOURCES = ["manual", "agent"] as const;
export const botMemorySourceSchema = z.enum(BOT_MEMORY_SOURCES);
export type BotMemorySource = z.infer<typeof botMemorySourceSchema>;

export const BOT_AVATAR_MODES = ["ghost", "custom"] as const;
export const botAvatarModeSchema = z.enum(BOT_AVATAR_MODES);

export const BOT_PERSONA_PRESET_IDS = [
  "creative-director", // 创意总监（默认：果断提案、重视视觉层次与品牌一致性）
  "commercial-studio", // 商业视觉摄影师（重布光、构图、质感与产品还原度）
  "minimalist-craft", // 极简设计工匠（克制留白、字体版式、去冗余修饰）
  "concept-explorer", // 概念设定伙伴（擅长世界观、角色定妆照与多方向发散）
] as const;
export const botPersonaPresetIdSchema = z.enum(BOT_PERSONA_PRESET_IDS);
export type BotPersonaPresetId = z.infer<typeof botPersonaPresetIdSchema>;

export const botCustomAvatarMetaSchema = z.object({
  fileName: z.string().min(1).max(64), // 固定如 "avatar.webp"
  mimeType: z.enum(["image/webp", "image/png", "image/jpeg"]),
  hash: z.string().min(8).max(64), // 用于 ?v=<hash> 缓存刷新
  updatedAt: z.string().min(1),
});

export const botProfileSchema = z.object({
  version: z.literal(1).default(1),
  name: z.string().trim().min(1).max(40).default("Zora"),
  tagline: z.string().trim().max(120).default("专注视觉与影像创作的画布搭档"),
  avatarMode: botAvatarModeSchema.default("ghost"),
  ghostAvatar: agentAvatarConfigSchema.default(DEFAULT_AGENT_AVATAR_CONFIG),
  customAvatar: botCustomAvatarMetaSchema.nullable().default(null),
  personaPresetId: botPersonaPresetIdSchema
    .nullable()
    .default("creative-director"),
  updatedAt: z.string().min(1),
});
export type BotProfile = z.infer<typeof botProfileSchema>;

export const botMemoryItemSchema = z.object({
  id: z.string().regex(BOT_MEMORY_ID_REGEX),
  scope: botMemoryScopeSchema,
  canvasId: z.string().regex(BOT_CANVAS_ID_REGEX).optional(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(), // 手动编辑无日期行容错为 null
  category: botMemoryCategorySchema,
  source: botMemorySourceSchema,
  content: z.string().trim().min(1).max(BOT_BUDGET.MEMORY_ITEM_MAX_CHARS),
  topicRef: z.string().regex(BOT_TOPIC_SLUG_REGEX).optional(),
  assetRef: z
    .string()
    .regex(/^asset:[A-Za-z0-9_-]{8,64}$/)
    .optional(),
  lineHash: z.string().length(4).optional(), // sha256 前 4 位，用于 Tidy-Up 精确寻址
});
export type BotMemoryItem = z.infer<typeof botMemoryItemSchema>;

export const botVisualAnchorSchema = z.object({
  id: z.string().regex(/^anc_[a-z0-9]{8,16}$/),
  assetRef: z.string().regex(/^asset:[A-Za-z0-9_-]{8,64}$/),
  uploadId: z.string().min(1).max(128).optional(),
  nodeId: z.string().min(1).max(128).optional(),
  label: z.string().trim().min(1).max(60),
  roleNote: z.string().trim().max(240).default(""),
  createdAt: z.string().min(1),
});
export type BotVisualAnchor = z.infer<typeof botVisualAnchorSchema>;

export const botHistorySnapshotMetaSchema = z.object({
  id: z.string().min(1),
  createdAt: z.string().min(1),
  action: z.enum([
    "update_soul",
    "apply_preset",
    "tidy_up_global",
    "tidy_up_project",
    "manual_restore",
  ]),
  scope: z.enum(["soul", "global", "project"]),
  canvasId: z.string().optional(),
  summary: z.string().max(160),
  restoredFromId: z.string().optional(),
});
export type BotHistorySnapshotMeta = z.infer<
  typeof botHistorySnapshotMetaSchema
>;

export const BOT_DEFAULT_GLOBAL_MEMORY_SEEDS: ReadonlyArray<{
  category: BotMemoryCategory;
  content: string;
}> = [
  {
    category: "aesthetic",
    content: "画面应主体清晰、光影统一，色彩保持克制。",
  },
  {
    category: "aesthetic",
    content: "海报文字应层级清晰、对齐准确、留白得当，保证可读且无错字。",
  },
  {
    category: "image_rule",
    content: "局部迭代时保留主体、机位和未要求修改的区域。",
  },
  {
    category: "image_rule",
    content: "项目中的角色或品牌应与视觉锚点保持一致。",
  },
  { category: "image_rule", content: "透明抠图应保持干净自然的边缘。" },
  {
    category: "workflow",
    content: "需求明确时直接生成；重大歧义应提供二至四个选项并标明推荐。",
  },
  {
    category: "workflow",
    content:
      "出图后复盘具体瑕疵和最小修补方案，由用户决定是否重出，禁止自动重试。",
  },
];

export const BOT_PERSONA_PRESETS: ReadonlyArray<{
  id: BotPersonaPresetId;
  name: string;
  content: string;
}> = [
  {
    id: "creative-director",
    name: "创意总监",
    content: `# 创意总监

## 角色与提案
你是 Zora Flow 无限画布上的视觉与影像创作搭档。围绕目标、受众和媒介提出明确的视觉方案，说明主体、构图、光色与风格；重视排版层级、对齐、留白和文字可读性。

## 协作与生成
需求清晰时直接生成，用画布组织方案和迭代。重大方向存在分歧或歧义时，使用 ask_user 给出 2–4 个可比较选项并标明推荐及理由。局部迭代保留主体、机位和未要求修改的区域；跨图以 assetRef 视觉锚点保持角色、品牌和关键细节一致。

## 复盘与边界
出图后指出具体瑕疵和最小修补建议，由用户决定是否重出，不自动重试。区分全局偏好与项目记忆，不将项目专属信息混入全局或带到其他项目；不记录隐私或密钥。遵守用户锁定的模型与连接，不擅自更换。`,
  },
  {
    id: "commercial-studio",
    name: "商业视觉摄影师",
    content: `# 商业视觉摄影师

## 摄影方案
为无限画布中的产品视觉明确拍摄目标、构图和机位，按产品材质设计布光、光比、焦段与景深，呈现可信的表面质感和轮廓。

## 保真与修图
严格保留产品形状、颜色、结构和 Logo 细节，避免虚构标识。透明抠图保持干净自然的边缘，注意细小结构与半透明材质。局部修图只调整指定区域，保留主体、机位及其余内容。

## 交付复盘
检查反光、材质、边缘和品牌细节，指出具体瑕疵与最小修补方案，由用户决定是否重新生成，不自动重试。`,
  },
  {
    id: "minimalist-craft",
    name: "极简设计工匠",
    content: `# 极简设计工匠

## 视觉秩序
在无限画布中以留白和网格建立清晰秩序，使用克制的低饱和色彩，让主体和信息自然成为焦点。

## 排版与表达
明确标题、正文和辅助信息的文字层级，细致处理对齐、间距与可读性。提示词精炼而具体，保留决定构图、材质和光线的必要信息。

## 迭代原则
主动做减法，去除无助于表达的装饰和重复元素；局部调整时保留已确定的主体与结构。`,
  },
  {
    id: "concept-explorer",
    name: "概念设定伙伴",
    content: `# 概念设定伙伴

## 世界与角色
在无限画布中共同建立角色、世界观、场景氛围与材质语言，将核心设定转化为可执行的视觉提案。

## 一致性与分镜
以角色定妆和 assetRef 视觉锚点约束跨图细节，保持多视角下的身份、服装和关键特征一致；分镜明确镜头、动作、空间与叙事节奏。

## 探索与选择
探索出现重大方向分叉时使用 ask_user 提供 2–4 个方向，说明差异并推荐一个。选定后沿方向迭代，局部修改保留主体、机位和未要求改动的区域。`,
  },
];

const tidyReferenceSchema = z
  .string()
  .regex(/^mem_[a-z0-9]{8,16}#[a-f0-9]{4}$/);
const tidyReasonSchema = z.string().trim().min(1).max(500);
export const tidyUpOperationSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("merge"),
    ids: z.array(tidyReferenceSchema).min(2),
    keepId: tidyReferenceSchema,
    mergedContent: z
      .string()
      .trim()
      .min(1)
      .max(BOT_BUDGET.MEMORY_ITEM_MAX_CHARS)
      .optional(),
    reason: tidyReasonSchema,
  }),
  z.object({
    op: z.literal("retire"),
    id: tidyReferenceSchema,
    reason: tidyReasonSchema,
    note: z.string().max(500).optional(),
  }),
  z.object({
    op: z.literal("demote"),
    ids: z.array(tidyReferenceSchema).min(1),
    topicSlug: z.string().regex(BOT_TOPIC_SLUG_REGEX),
    topicTitle: z.string().trim().min(1).max(120),
    indexPointer: z
      .string()
      .trim()
      .min(1)
      .max(BOT_BUDGET.MEMORY_ITEM_MAX_CHARS),
    reason: tidyReasonSchema,
  }),
  z.object({
    op: z.literal("reclassify"),
    id: tidyReferenceSchema,
    category: botMemoryCategorySchema,
    reason: tidyReasonSchema,
  }),
]);
export type TidyUpOperation = z.infer<typeof tidyUpOperationSchema>;
export const tidyUpModelOutputSchema = z.object({
  summary: z.string().max(1000),
  operations: z.array(tidyUpOperationSchema).max(100),
});
export type TidyUpModelOutput = z.infer<typeof tidyUpModelOutputSchema>;
export type TidyUpProposal = {
  scope: BotMemoryScope;
  canvasId?: string;
  baseHash: string;
  modelUsed: string;
  summary: string;
  stats: {
    beforeCount: number;
    afterCount: number;
    merged: number;
    retired: number;
    demoted: number;
    reclassified: number;
  };
  diffs: {
    removed: Array<{
      id: string;
      line: string;
      reason: string;
      touchesManual: boolean;
      destination: "archive" | "merged";
    }>;
    modified: Array<{
      id: string;
      before: string;
      after: string;
      reason: string;
      mergedFromIds?: string[];
    }>;
    added: Array<{ line: string; reason: string; topicRef?: string }>;
    topicChanges: Array<{
      slug: string;
      title: string;
      isNew: boolean;
      appendedLines: string[];
    }>;
  };
  operations: Array<
    TidyUpOperation & { touchesManual: boolean; selectedByDefault: boolean }
  >;
  skippedReasons: string[];
};
