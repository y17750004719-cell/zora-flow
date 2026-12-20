import { midjourneyRequest, submitMidjourney } from "@/lib/midjourney-api";
import {
  type MjButton,
  classifyMjButton,
  mjParamsSchema,
  workflowMidjourneyOutput,
} from "@zora/shared";
import { useRef, useState } from "react";
import type { WorkflowNode } from "../types";
import { useWorkflowCanvas } from "../workflow-context";
export function useMidjourneyActions(node: Pick<WorkflowNode, "id" | "data">) {
  const context = useWorkflowCanvas();
  const busy = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  async function action(button: MjButton, remixPrompt?: string) {
    const source = workflowMidjourneyOutput(node.data);
    if (
      busy.current ||
      !source ||
      !context.appendImage ||
      !context.persistNow ||
      !classifyMjButton(button).supported
    )
      return;
    busy.current = true;
    setSubmitting(true);
    setError("");
    let child: string | undefined;
    try {
      const mjRunKey = crypto.randomUUID();
      child = context.appendImage(
        node.id,
        {
          label: `Midjourney · ${button.label}`,
          mjParams: mjParamsSchema.parse(node.data.mjParams ?? {}),
          mjRunKey: mjRunKey,
          status: "queued",
          outputs: [],
          mjAction: {
            sourceNodeId: node.id,
            sourceJobId: source.jobId,
            customId: button.customId,
            ...(remixPrompt ? { remixPrompt } : {}),
          },
        },
        "midjourney-result",
      );
      context.setEdges((edges) => [
        ...edges,
        {
          id: crypto.randomUUID(),
          source: node.id,
          sourceHandle: "image",
          target: child ?? "",
          targetHandle: "lineage",
        },
      ]);
      await context.persistNow();
      const { job } = await submitMidjourney(context.accessToken, "action", {
        canvasId: context.canvas.id,
        nodeId: child,
        mjRunKey,
        sourceNodeId: node.id,
        sourceJobId: source.jobId,
        customId: button.customId,
        ...(remixPrompt ? { remixPrompt } : {}),
      });
      context.updateNodeData(child, {
        jobId: job.id,
        status: "queued",
        mjRunKey: undefined,
      });
      await context.persistNow();
    } catch (e) {
      const message = e instanceof Error ? e.message : "动作提交失败。";
      setError(message);
      if (child)
        context.updateNodeData(child, { status: "failed", error: message });
    } finally {
      busy.current = false;
      setSubmitting(false);
    }
  }
  async function seed() {
    const source = workflowMidjourneyOutput(node.data);
    if (!source) return;
    try {
      const { seed } = await midjourneyRequest<{ seed: number }>(
        context.accessToken,
        "seed",
        {
          canvasId: context.canvas.id,
          nodeId: node.id,
          sourceJobId: source.jobId,
        },
      );
      const current = context.nodesRef.current.find(
        (item) => item.id === node.id,
      );
      if (!current) return;
      context.updateNodeData(node.id, {
        ...(current.data.originJobId === source.jobId && current.data.mjResult
          ? { mjResult: { ...current.data.mjResult, seed } }
          : {}),
        outputs: current.data.outputs?.map((output) =>
          output.jobId === source.jobId
            ? { ...output, mjResult: { ...source.result, seed } }
            : output,
        ),
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Seed 获取失败。");
    }
  }
  function fillSeed(seed: number) {
    const visited = new Set<string>();
    let id = node.id;
    while (!visited.has(id)) {
      visited.add(id);
      const current = context.nodesRef.current.find((n) => n.id === id);
      if (
        current?.type === "image-generator" ||
        current?.type === "midjourney-generator"
      ) {
        context.updateNodeData(id, {
          mjParams: {
            ...mjParamsSchema.parse(current.data.mjParams ?? {}),
            seed,
          },
        });
        return;
      }
      const parent = context.edgesRef.current.find(
        (e) => e.target === id && e.targetHandle === "lineage",
      );
      if (!parent) break;
      id = parent.source;
    }
    setError("上游生成节点已移除。");
  }
  return { action, seed, fillSeed, error, setError, busy: submitting };
}
