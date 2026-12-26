import { createInterface } from "node:readline";
const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize")
    process.stdout.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          protocolVersion: 1,
          agentCapabilities: {},
          authMethods: [
            { id: "browser", name: "Browser" },
            {
              type: "terminal",
              id: "terminal",
              name: "Terminal",
              args: ["login", "quote\x27value"],
              env: { FIXTURE: "safe value" },
            },
          ],
        },
      })}\n`,
    );
  if (message.method === "authenticate")
    process.stdout.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: message.id, result: {} })}\n`,
    );
});

input.on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "session/new")
    process.stdout.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          sessionId: "fixture",
          configOptions: [
            {
              id: "model",
              name: "Model",
              type: "select",
              category: "model",
              currentValue: "m1",
              options: [
                { value: "m1", name: "Model One" },
                {
                  group: "more",
                  name: "More",
                  options: [{ value: "m2", name: "Model Two" }],
                },
              ],
            },
          ],
        },
      })}\n`,
    );
});
