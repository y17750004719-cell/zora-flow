import { ToolMessage } from "@langchain/core/messages";
import { isToolProhibited } from "@zora/shared";
import { createMiddleware } from "langchain";
import { structuredLogger } from "../utils/structured-logger.js";

export function createReadonlyToolsMiddleware(
  allowedRunTools: readonly string[] = [],
) {
  const allowed = new Set(allowedRunTools);
  const canCall = (name: string) =>
    allowed.has(name) || !isToolProhibited(name);
  return createMiddleware({
    name: "readonlyToolsMiddleware",
    wrapModelCall: async (request, handler) => {
      const tools = request.tools.filter(
        (tool) =>
          typeof tool === "object" &&
          tool !== null &&
          "name" in tool &&
          typeof tool.name === "string" &&
          canCall(tool.name),
      );
      structuredLogger.info("agent_tools_filtered", {
        total: request.tools.length,
        safe: tools.length,
        prohibited: request.tools.length - tools.length,
      });
      return handler({ ...request, tools });
    },
    wrapToolCall: async (request, handler) => {
      if (canCall(request.toolCall.name)) return handler(request);
      structuredLogger.warn("agent_tool_prohibited", {
        toolName: request.toolCall.name,
      });
      return new ToolMessage({
        content: `PERMISSION DENIED: Tool "${request.toolCall.name}" is disabled in read-only mode. This assistant can only read and analyze content, not modify files, edit canvas items, or execute commands. Do not retry this tool.`,
        status: "error",
        name: request.toolCall.name,
        tool_call_id: request.toolCall.id ?? "",
      });
    },
  });
}

export const readonlyToolsMiddleware = createReadonlyToolsMiddleware();
