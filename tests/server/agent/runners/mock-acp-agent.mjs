import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const input = createInterface({ input: process.stdin });
const send = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
input.on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "session/cancel") {
    if (process.env.MOCK_ACP_LOG)
      appendFileSync(process.env.MOCK_ACP_LOG, "cancel\n");
    return;
  }
  if (message.id === undefined) return;
  if (message.method === "initialize")
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        authMethods: [],
      },
    });
  if (message.method === "session/new")
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: { sessionId: "mock-session" },
    });
  if (message.method === "session/load")
    send(
      message.params.sessionId === "expired"
        ? {
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32602, message: "Session unavailable" },
          }
        : { jsonrpc: "2.0", id: message.id, result: {} },
    );
  if (message.method === "session/prompt")
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "mock-session",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "hello" },
        },
      },
    });
  if (
    message.method === "session/prompt" &&
    message.params.prompt.some((part) => part.text?.includes("finish"))
  )
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: { stopReason: "end_turn" },
    });
});
