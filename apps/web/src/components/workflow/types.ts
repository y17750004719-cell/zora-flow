import type { ImageModelInfo, VideoModelInfo } from "@/lib/server-api";
import type { imageActionAdapters } from "@/providers/addons";
import type { WorkflowImageSettings } from "@/providers/image-options";
import type { Node } from "@xyflow/react";
import type { Connection, Edge } from "@xyflow/react";
import type {
  AgentAvatarConfig,
  ImageMarker,
  ImageOutputOptions,
  LayerDecompositionOptions,
  LayerFrameItem,
  ModelInfo,
  WorkflowActions,
  WorkflowCanvasDetail,
  WorkflowCanvasNode,
} from "@zora/shared";
import type { RefObject } from "react";
import type { ImageAction } from "./utils/image-action";
import type { createPreviewQualityController } from "./utils/preview-quality";
export type WorkflowNodeType = string;

export type WorkflowOutput = {
  id: string;
  assetId: string;
  imageUrl?: string;
  videoUrl?: string;
  durationSeconds?: number;
  providerMetadata?: Record<string, unknown>;
  sourceModel?: string;
  providerOptions?: Record<string, unknown>;
  width: number;
  height: number;
  mimeType: string;
  createdAt: string;
  jobId: string;
  mjResult?: import("@zora/shared").MjResult | undefined;
};

export type WorkflowNodeData = Record<string, unknown> & {
  mjParams?: import("@zora/shared").MjParams | undefined;
  mjResult?: import("@zora/shared").MjResult | undefined;
  mjRunKey?: string | undefined;
  mjProgress?: string | undefined;
  label: string;
  markers?: ImageMarker[] | undefined;
  markersVisible?: boolean | undefined;
  appId?: WorkflowCanvasNode["data"]["appId"];
  editorMode?: WorkflowCanvasNode["data"]["editorMode"];
  previewRevision?: WorkflowCanvasNode["data"]["previewRevision"];
  designDocumentId?: WorkflowCanvasNode["data"]["designDocumentId"];
  previewAssetId?: WorkflowCanvasNode["data"]["previewAssetId"];
  sourceRevision?: WorkflowCanvasNode["data"]["sourceRevision"];
  origin?: "agent" | undefined;
  duration?: number | undefined;
  enableAudio?: boolean | undefined;
  firstFrameAssetId?: string | undefined;
  lastFrameAssetId?: string | undefined;
  referenceImageOrder?: string[] | undefined;
  referenceTextOrder?: string[] | undefined;
  firstFrameUrl?: string | undefined;
  lastFrameUrl?: string | undefined;
  uploading?: boolean | undefined;
  outputFormat?: ImageOutputOptions["outputFormat"];
  providerOptions?: Record<string, unknown> | undefined;
  background?: ImageOutputOptions["background"];
  outputCompression?: ImageOutputOptions["outputCompression"];
  complexity?: ImageOutputOptions["complexity"];
  moderation?: ImageOutputOptions["moderation"];
  frameCount?: ImageOutputOptions["frameCount"];
  frameDurationMs?: ImageOutputOptions["frameDurationMs"];
  svg?: ImageOutputOptions["svg"];
  assetId?: string | undefined;
  layers?: LayerFrameItem[] | undefined;
  canvasWidth?: number | undefined;
  canvasHeight?: number | undefined;
  compositeSignature?: string | undefined;
  imageUrl?: string | undefined;
  fileName?: string | undefined;
  mimeType?: string | undefined;
  prompt?: string | undefined;
  text?: string | undefined;
  model?: string | undefined;
  imageSettingsByModel?: Record<string, WorkflowImageSettings> | undefined;
  aspectRatio?: string | undefined;
  quality?: string | undefined;
  thinkingLevel?: "minimal" | "medium" | "high" | undefined;
  resolution?: string | undefined;
  size?: string | undefined;
  inputFidelity?: "high" | "low" | undefined;
  outputs?: WorkflowOutput[] | undefined;
  currentOutputId?: string | undefined;
  status?: "idle" | "queued" | "running" | "succeeded" | "failed" | undefined;
  originJobId?: string | undefined;
  originRunId?: string | undefined;
  imageAction?: WorkflowCanvasNode["data"]["imageAction"];
  jobId?: string | undefined;
  uncertainJobId?: string | undefined;
  recoverableDownloadJobId?: string | undefined;
  error?: string | undefined;
};

export type WorkflowNode = Node<WorkflowNodeData, WorkflowNodeType>;
export type ImageReference = {
  key: string;
  assetId: string;
  imageUrl?: string;
  mimeType?: string | undefined;
  label: string;
  edgeId?: string;
  sourceNodeId?: string;
  slot?: "first" | "last";
};

export type PreparedImageAction = Awaited<
  ReturnType<(typeof imageActionAdapters)[number]["prepare"]>
>;

export type WorkflowCanvasContextValue = {
  alignSelected?: ReturnType<
    typeof import("./hooks/use-workflow-arrange").useWorkflowArrange
  >["alignSelected"];
  arrangeSelected?: ReturnType<
    typeof import("./hooks/use-workflow-arrange").useWorkflowArrange
  >["arrangeSelected"];
  agentSyncNodeIds?: ReadonlySet<string>;
  extractVideoFrame?: (
    nodeId: string,
    output: WorkflowOutput,
    frame: import("./utils/video-frame-extract").CapturedVideoFrame,
    signal: AbortSignal,
  ) => Promise<void>;
  runVisualImageEdit?: (
    request: import("./hooks/use-visual-image-edit").VisualImageEditRequest,
  ) => Promise<void>;
  accessToken: string;
  editInPhotoCraft?: (assetId: string, mimeType: string, label: string) => void;
  canvas: WorkflowCanvasDetail;
  nodesRef: { current: WorkflowNode[] };
  edgesRef: { current: Edge[] };
  isValidConnection?: (connection: Connection | Edge) => boolean;
  setEdges: (update: (edges: Edge[]) => Edge[]) => void;
  cancelJob: (jobId: string) => Promise<void>;
  imageModels: ImageModelInfo[];
  midjourneyConnections?:
    | import("@/lib/midjourney-api").MjConnectionSummary[]
    | undefined;
  videoModels: VideoModelInfo[];
  chatModels?: ModelInfo[] | undefined;
  defaultChatModel?: string | undefined;
  openProviderSettings?: (() => Promise<void>) | undefined;
  textGeneration?: ReturnType<
    typeof import("./hooks/use-text-generation").useTextGeneration
  >;
  overlayBlocked?: boolean;
  previewQuality?: ReturnType<typeof createPreviewQualityController>;
  composerBoundaryRef?: RefObject<HTMLDivElement | null>;
  imageConnection?: {
    nodeId: string;
    ports: string[];
    finish(portId?: string): void;
  } | null;
  availableImages: Pick<ImageReference, "assetId" | "imageUrl" | "label">[];
  startImageSelection: (nodeId: string, portId?: string) => void;
  uploadImage: (
    nodeId: string,
    file: File,
    slot?: "first" | "last" | { portId: string },
  ) => void;
  runLayerDecomposition?: (
    sourceNodeId: string,
    imageAssetId: string,
    aspectRatio: string,
    note?: string,
    options?: LayerDecompositionOptions,
  ) => Promise<void>;
  runImageAction?: (
    action: NonNullable<WorkflowNodeData["imageAction"]>,
    retryId?: string,
    options?: {
      targetAspectRatio: string;
      onQueued?: () => void;
      prepared?: PreparedImageAction | undefined;
    },
  ) => Promise<void>;
  actions?: WorkflowActions | undefined;
  refreshImageActions?: (() => Promise<void>) | undefined;
  openImageTools?: ((action?: ImageAction) => Promise<void>) | undefined;
  uploadAsset?: (file: File) => Promise<string>;
  persistNow?: () => Promise<void>;
  syncRemote?: () => Promise<void>;
  appendImage?: (
    sourceId: string,
    data: WorkflowNodeData,
    type?: string,
  ) => string;
  updateNodeData: (nodeId: string, patch: Partial<WorkflowNodeData>) => void;
  editingTextNodeId?: string | null;
  setEditingTextNodeId?: (nodeId: string | null, previousId?: string) => void;
  updateTextNodeContent?: (nodeId: string, text: string) => void;
  resolveIncomingImages: (nodeId: string) => ImageReference[];
  reorderNodeReferences?: (
    nodeId: string,
    fromKey: string,
    toKey: string,
  ) => void;
  removeNodeReference?: (nodeId: string, key: string) => void;
  reorderNodeTextReferences?: (
    nodeId: string,
    from: number,
    to: number,
  ) => void;
  removeNodeTextReference?: (nodeId: string, key: string) => void;
  runNode: (nodeId: string) => void;
  retrySavedDownload?: (nodeId: string) => Promise<void>;
  selectOutput: (nodeId: string, outputId: string) => void;
  layerFrames?: ReturnType<
    typeof import("./layer-frame/use-layer-frame-dnd").useLayerFrameDnd
  > & {
    compositeFailures?: Readonly<Record<string, string>>;
    ensureFresh: (nodeId: string) => Promise<string>;
    commit: () => void;
  };
  addonHost: unknown;
  addonCanvasContexts: Record<string, unknown>;
};

export type WorkflowCanvasProps = {
  canvas: WorkflowCanvasDetail;
  accessToken: string;
  projectName: string;
  imageModels: ImageModelInfo[];
  midjourneyConnections?:
    | import("@/lib/midjourney-api").MjConnectionSummary[]
    | undefined;
  videoModels?: VideoModelInfo[];
  chatModels?: ModelInfo[] | undefined;
  defaultChatModel?: string | undefined;
  openProviderSettings?: WorkflowCanvasContextValue["openProviderSettings"];
  imageActions?: WorkflowActions | undefined;
  refreshImageActions?: WorkflowCanvasContextValue["refreshImageActions"];
  syncRemote?: WorkflowCanvasContextValue["syncRemote"];
  openImageTools?: WorkflowCanvasContextValue["openImageTools"];
  initialPrompt?: string | undefined;
  initialSessionId?: string | undefined;
  onSessionChange?: ((sessionId: string) => void) | undefined;
  ws?: import("@/hooks/use-websocket").WebSocketHandle;
  beforeLeaveRef?: RefObject<(() => Promise<void>) | null>;
  agentAvatar?: AgentAvatarConfig;
  openAgentAvatarSettings?: () => Promise<void>;
};
