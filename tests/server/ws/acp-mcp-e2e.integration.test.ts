import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tool } from "langchain";
import { expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { z } from "zod/v4";
import { buildApp } from "../../../apps/server/src/app.js";
import { loadServerEnv } from "../../../apps/server/src/config/env.js";
import { closeSqlite } from "../../../apps/server/src/database/sqlite-connection.js";
import { createLocalRequestAuthenticator } from "../../../apps/server/src/database/user.js";
import { createViewerService } from "../../../apps/server/src/features/bootstrap/ensure-user-foundation.js";
import { createChatService } from "../../../apps/server/src/features/chat/chat-service.js";
import { createThreadService } from "../../../apps/server/src/features/chat/thread-service.js";
import { createProjectService } from "../../../apps/server/src/features/projects/project-service.js";
import {
  createLocalClient,
  createLocalClientFactory,
} from "../../../apps/server/src/local-client.js";

vi.mock("../../../apps/server/src/agent/accounts/account-status.js", () => ({
  createAccountStatusReader: () => ({
    read: async () => ({
      loggedIn: true,
      usageStatus: "unavailable",
      liveCheckedAt: new Date().toISOString(),
    }),
    invalidate() {},
  }),
}));

vi.mock(
  "../../../apps/server/src/agent/workspace-skills.js",
  async (original) => ({
    ...(await original<
      typeof import("../../../apps/server/src/agent/workspace-skills.js")
    >()),
    loadWorkspaceSkills: async () => [
      {
        name: "poster",
        description: "Poster fixture",
        content: "Poster skill instructions",
        files: [],
      },
    ],
  }),
);

vi.mock("../../../apps/server/src/agent/tools/index.js", () => ({
  createMainAgentTools: () =>
    ["inspect_canvas", "generate_image", "image_search"].map((name) =>
      tool(
        async (_input) => {
          if (name === "image_search")
            return {
              query: "Poster",
              summary: "One image",
              images: [
                {
                  id: "fixture",
                  title: "Poster",
                  proxyToken: "fixture-proxy",
                  imageUrl: "https://example.invalid/preview.png",
                },
              ],
            };
          if (name === "generate_image")
            return {
              imageRef: "asset:image",
              imageUrl: "/image.png",
              width: 4,
              height: 4,
              mimeType: "image/png",
              canvasNodeId: "node",
              generationDetails: {
                version: 1,
                medium: "image",
                preferenceMode: "manual",
                modelSource: "manual_preference",
                model: "fixture-image",
                submission: "queued",
                selected: { aspectRatio: "1:1" },
                effective: { aspectRatio: "1:1" },
                task: { inputImageCount: 0, hasInputVideo: false },
              },
            };
          return { nodes: [] };
        },
        { name, schema: z.object({}).passthrough() },
      ),
    ),
}));

async function allocatePort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (!address || typeof address === "string")
    throw new Error("Loopback port unavailable");
  return address.port;
}

it.each([true, false])(
  "connects a mock ACP agent over WebSocket with HTTP MCP %s",
  async (httpMcp) => {
    const root = await mkdtemp(join(tmpdir(), "acp-mcp-e2e-"));
    const port = await allocatePort();
    const env = loadServerEnv(
      {
        port,
        dataRoot: root,
        localStorageRoot: join(root, "storage"),
        authMode: "local",
        agentBackendMode: "state",
        providerConnections: [],
      },
      {},
    );
    vi.stubEnv("HOME", root);
    const script = join(root, "mock-acp.mjs");
    const log = join(root, "log");
    await writeFile(
      join(root, "agent-registry-cache.json"),
      JSON.stringify({
        fetchedAt: Date.now(),
        registry: {
          version: "1",
          agents: [
            {
              id: "gemini",
              name: "Mock Gemini",
              version: "1",
              distribution: {},
            },
            {
              id: "claude-acp",
              name: "Mock Claude",
              version: "1",
              distribution: {},
            },
          ],
        },
      }),
    );
    await writeFile(
      script,
      `#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
if (process.argv.includes('--version')) { process.stdout.write('1.0.0\\n'); process.exit(0); }
const send = x => process.stdout.write(JSON.stringify(x) + '\\n');
let server; let bridge; const pending = new Map();
createInterface({input:process.stdin}).on('line', async line => {
 const m = JSON.parse(line); const reply = result => send({jsonrpc:'2.0',id:m.id,result});
 if (m.method === 'initialize') return reply({protocolVersion:1,agentCapabilities:{loadSession:true,mcpCapabilities:{http:${JSON.stringify(httpMcp)}}},authMethods:[]});
 if (m.method === 'session/new' || m.method === 'session/load') { const cwdFile=${JSON.stringify(log)}+'.cwd'; if (m.method==='session/new') writeFileSync(cwdFile,m.params.cwd); else if (!existsSync(cwdFile) || readFileSync(cwdFile,'utf8')!==m.params.cwd) process.exit(9); server=m.params.mcpServers[0]; if (!${JSON.stringify(httpMcp)}) { bridge=spawn(server.command,server.args,{env:{...process.env,...Object.fromEntries(server.env.map(e=>[e.name,e.value]))},stdio:['pipe','pipe','pipe']}); createInterface({input:bridge.stdout}).on('line',line=>{const msg=JSON.parse(line);const done=pending.get(msg.id);if(done){pending.delete(msg.id);done(msg)}}); } appendFileSync(${JSON.stringify(log)},m.method+'\\n'); return reply(m.method === 'session/new' ? {sessionId:'fixture-session'} : {}); }
 if (m.method === 'session/cancel') { appendFileSync(${JSON.stringify(log)}, 'cancel\\n'); return; }
 if (m.method !== 'session/prompt') return;
 if (m.params.prompt.some(p => p.text?.endsWith('Switch fixture')) && !process.env.CLAUDE_CONFIG_DIR) return send({jsonrpc:'2.0',id:m.id,error:{code:429,message:'rate limited'}});
 if (m.params.prompt.some(p => p.text?.endsWith('Switch fixture')) && process.env.CLAUDE_CONFIG_DIR && !m.params.prompt.some(p => p.text?.includes('<conversation_handoff_context>'))) process.exit(12);
 if (m.params.prompt.some(p => p.text?.endsWith('Stop fixture'))) { send({jsonrpc:'2.0',method:'session/update',params:{sessionId:'fixture-session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Ready to stop'}}}}); return; }
 for (const name of ['inspect_canvas','read_skill','generate_image','image_search']) {
   const request={jsonrpc:'2.0',id:name,method:'tools/call',params:{name,arguments:name==='read_skill'?{slug:'poster'}:{prompt:'Poster'}}};
   let result;
   if (${JSON.stringify(httpMcp)}) { const response=await fetch(server.url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:server.headers[0].value},body:JSON.stringify(request)}); result=await response.json(); if(!response.ok) process.exit(8); }
   else { result=await new Promise(resolve=>{pending.set(name,resolve);bridge.stdin.write(JSON.stringify(request)+'\\n')}); }
   if(!result.result || result.result.isError) process.exit(8);
   send({jsonrpc:'2.0',method:'session/update',params:{sessionId:'fixture-session',update:{sessionUpdate:'tool_call',toolCallId:name,name:'mcp__zora_canvas__'+name,title:name}}});
   send({jsonrpc:'2.0',method:'session/update',params:{sessionId:'fixture-session',update:{sessionUpdate:'tool_call_update',toolCallId:name,status:'completed'}}});
 }
 send({jsonrpc:'2.0',method:'session/update',params:{sessionId:'fixture-session',update:{sessionUpdate:'usage_update',used:15,size:100}}});
 send({jsonrpc:'2.0',method:'session/update',params:{sessionId:'fixture-session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Finished'}}}});
 reply({stopReason:'end_turn'});
});`,
    );
    await chmod(script, 0o700);
    const app = buildApp({ env });
    const sockets: WebSocket[] = [];
    try {
      const admin = createLocalClient(env);
      const user = await createLocalRequestAuthenticator().authenticate({
        headers: {},
      });
      if (!user) throw new Error("Local user unavailable");
      const createUserClient = createLocalClientFactory(env);
      const viewerService = createViewerService({
        getAdminClient: () => admin,
      });
      await viewerService.ensureViewer(user);
      const project = await createProjectService({
        createUserClient,
        viewerService,
        localStorageRoot: env.localStorageRoot,
      }).createProject(user, { name: "ACP mock" });
      const canvasId = project.primaryCanvas?.id;
      if (!canvasId) throw new Error("Canvas unavailable");
      const threadService = createThreadService({ createUserClient });
      const chat = createChatService({ createUserClient, threadService });
      await app.listen({ host: "127.0.0.1", port });
      expect(
        (
          await app.inject({
            method: "PUT",
            url: "/api/agent-center/agents/gemini/config",
            payload: { enabled: true, binaryPath: script },
          })
        ).statusCode,
      ).toBe(200);
      const session = await chat.createSession(
        user,
        canvasId,
        "ACP mock session",
      );
      const stream = async (prompt = "Poster", engine = "gemini") => {
        await chat.createMessage(user, session.id, {
          role: "user",
          content: prompt,
        });
        const socket = new WebSocket(
          `ws://127.0.0.1:${port}/api/ws?connectionId=${session.id}-${sockets.length}`,
        );
        sockets.push(socket);
        return new Promise<Array<Record<string, unknown>>>(
          (resolve, reject) => {
            const events: Array<Record<string, unknown>> = [];
            const timer = setTimeout(
              () => reject(new Error("ACP stream timed out")),
              8000,
            );
            socket.once("error", reject);
            socket.once("open", () =>
              socket.send(
                JSON.stringify({
                  type: "command",
                  action: "agent.run",
                  payload: {
                    agentEngine: engine,
                    sessionId: session.id,
                    conversationId: canvasId,
                    canvasId,
                    prompt,
                  },
                }),
              ),
            );
            socket.on("message", (raw) => {
              const msg = JSON.parse(raw.toString());
              if (msg.type !== "event") return;
              events.push(msg.event);
              if (msg.event.delta === "Ready to stop")
                socket.send(
                  JSON.stringify({
                    type: "command",
                    action: "agent.cancel",
                    payload: { runId: msg.event.runId },
                  }),
                );
              if (
                ["run.completed", "run.failed", "run.canceled"].includes(
                  msg.event.type,
                )
              ) {
                clearTimeout(timer);
                resolve(events);
              }
            });
          },
        );
      };
      for (let i = 0; i < 2; i++) {
        const events = await stream();
        expect(events.at(-1)).toMatchObject({ type: "run.completed" });
        expect(events).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              type: "context.updated",
              status: expect.objectContaining({ tokens: 15, capacity: 100 }),
            }),
            expect.objectContaining({
              type: "message.delta",
              delta: "Finished",
            }),
          ]),
        );
        expect(
          events
            .filter((e) => e.type === "tool.started")
            .map((e) => e.toolName),
        ).toEqual([
          "inspect_canvas",
          "read_skill",
          "generate_image",
          "image_search",
        ]);
      }
      expect((await stream("Stop fixture")).at(-1)).toMatchObject({
        type: "run.canceled",
      });
      expect(await readFile(log, "utf8")).toBe(
        "session/new\nsession/load\nsession/load\ncancel\n",
      );
      expect(
        (
          await app.inject({
            method: "PUT",
            url: "/api/agent-center/agents/claude-acp/config",
            payload: { enabled: true, binaryPath: script },
          })
        ).statusCode,
      ).toBe(200);
      const accountResponse = await app.inject({
        method: "POST",
        url: "/api/provider-accounts/providers/claude/accounts",
        payload: { label: "backup" },
      });
      expect(accountResponse.statusCode).toBe(200);
      expect(
        (
          await app.inject({
            method: "PUT",
            url: "/api/provider-accounts/settings",
            payload: { autoSwitchAccounts: true },
          })
        ).statusCode,
      ).toBe(200);
      const switched = await stream("Switch fixture", "claude-acp");
      expect(switched).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: "account.switched",
            toAccountId: accountResponse.json().id,
          }),
          expect.objectContaining({
            type: "tool.completed",
            toolName: "inspect_canvas",
          }),
        ]),
      );
      expect(switched.at(-1)).toMatchObject({ type: "run.completed" });
    } finally {
      for (const socket of sockets) socket.terminate();
      await app.close();
      closeSqlite(root);
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  },
  25_000,
);
