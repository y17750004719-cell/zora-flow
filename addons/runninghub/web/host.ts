import type { Edge } from "@xyflow/react";
import type { CanvasHost } from "@zora/addon-sdk";
import type { Definition } from "../workflow.js";

export type RunningHubCanvasNode = {
  id: string;
  type?: string;
  data: {
    label?: string;
    status?: string;
    jobId?: string;
    runKey?: string;
    definitionId?: string;
    revision?: number;
    workflowFields?: import("../workflow.js").Field[];
    inputs?: import("../workflow.js").Values;
    outputs?: {
      id: string;
      assetId: string;
      width: number;
      height: number;
      mimeType: string;
      createdAt: string;
      jobId: string;
      durationSeconds?: number;
      providerMetadata?: Record<string, unknown>;
      sourceModel?: string;
      providerOptions?: Record<string, unknown>;
      imageUrl?: string;
      videoUrl?: string;
    }[];
    currentOutputId?: string;
    resultNotice?: string;
    error?: string;
  };
};

export type RunningHubCanvasHost = CanvasHost<
  RunningHubCanvasNode,
  unknown,
  Edge
>;

export type RunningHubCanvasState = {
  workflows: Definition[];
  workflowEnabled: boolean;
  toolsEnabled: boolean;
  workflowNotice?: string | undefined;
  workflowSourceLabel(id: string): string;
  setWorkflowSlots(id: string, retained: Set<string>): void;
  cancelWorkflow(id: string, jobId?: string): Promise<void>;
};

export type RunningHubCanvasContext = RunningHubCanvasHost &
  RunningHubCanvasState;
