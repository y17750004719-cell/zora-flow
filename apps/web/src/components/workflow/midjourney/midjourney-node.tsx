import type { NodeProps } from "@xyflow/react";
import { workflowMidjourneyOutput } from "@zora/shared";
import { Sparkles } from "lucide-react";
import { GenerationFrame } from "../nodes/generation-node";
import { WorkflowPort } from "../nodes/workflow-node-frame";
import { WorkflowNodeLabel } from "../nodes/workflow-node-label";
import type { WorkflowNode } from "../types";
export function MidjourneyNode(props: NodeProps<WorkflowNode>) {
  const result = props.type === "midjourney-result";
  const mjResult = workflowMidjourneyOutput(props.data)?.result;
  return (
    <GenerationFrame
      node={props}
      header={
        <div translate="no" className="notranslate">
          <WorkflowNodeLabel
            icon={<Sparkles size={14} />}
            label={`Midjourney${result ? ` · ${mjResult?.sourceButtonLabel ?? "结果"}` : ""}${mjResult ? (mjResult.resultKind === "single" ? " · 高清单图" : " · 四宫格") : ""}${props.data.mjProgress ? ` · ${props.data.mjProgress}` : ""}`}
          />
        </div>
      }
      ports={
        <>
          <WorkflowPort
            type="target"
            id={result ? "lineage" : "image"}
            title={result ? "血缘来源" : "垫图"}
            connectable={props.isConnectable}
          />
          <WorkflowPort
            type="source"
            id="image"
            title="输出图片"
            connectable={props.isConnectable}
          />
        </>
      }
    />
  );
}
