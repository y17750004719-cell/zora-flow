import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { connection } from "../addon.js";
import {
  type Definition,
  definitionKey,
  fieldSchema,
  isMedia,
  remoteId,
  remoteSource,
  sourceLabel,
  sourceType,
  validateFieldValue,
  workflowId,
} from "../workflow.js";
import { inspectSource, type runningHubClient } from "./client.js";

type Store = {
  getConnections(): { connectionId: string }[];
  getActiveConnections(): { connectionId: string }[];
  isAddonEnabled(id: string): boolean;
};
export type DefinitionRouteOptions = {
  workspaceId: string;
  store: Store;
};
type RunningHubClient = ReturnType<typeof runningHubClient>;

const conflict = (message: string) =>
  Object.assign(new Error(message), { statusCode: 409 });
const save = remoteSource.and(
  z.object({
    name: z.string().trim().min(1).max(160),
    signature: z.string().length(64),
    revision: z.number().int().nonnegative(),
    fields: z.array(fieldSchema).max(128),
  }),
);

export function registerDefinitionRoutes(
  api: FastifyInstance,
  options: DefinitionRouteOptions,
  db: () => Database.Database,
  client: () => RunningHubClient,
) {
  const readDefinition = ({
    data,
    archived,
  }: { data: string; archived: number }): Definition => ({
    ...JSON.parse(data),
    connectionId: connection.connectionId,
    archived: !!archived,
    ...(archived > 1 ? { archivedAt: new Date(archived).toISOString() } : {}),
  });
  const list = (): Definition[] =>
    db()
      .prepare(
        "SELECT r.data,d.archived FROM rh_definitions d JOIN rh_revisions r ON r.id=d.id AND r.revision=d.revision WHERE d.workspace=? ORDER BY d.rowid",
      )
      .all(options.workspaceId)
      .map((row: unknown) =>
        readDefinition(row as { data: string; archived: number }),
      );

  api.get("/definitions", async () => ({
    definitions: list(),
    configured: options.store
      .getActiveConnections()
      .some((item) => item.connectionId === connection.connectionId),
    enabled: options.store.isAddonEnabled("runninghub"),
  }));
  api.get("/definitions/:id/:revision", async (req) => {
    const { id, revision } = z
      .object({
        id: z.string().uuid(),
        revision: z.coerce.number().int().positive(),
      })
      .parse(req.params);
    const row = db()
      .prepare(
        "SELECT r.data,d.archived FROM rh_revisions r JOIN rh_definitions d ON d.id=r.id WHERE d.workspace=? AND r.id=? AND r.revision=?",
      )
      .get(options.workspaceId, id, revision) as
      | { data: string; archived: number }
      | undefined;
    if (!row)
      throw Object.assign(new Error("找不到工作流版本。"), {
        statusCode: 404,
      });
    return readDefinition(row);
  });
  api.post("/test", async () => {
    await client().test();
    return { ok: true };
  });
  api.post("/preview", async (req) => {
    const { source, sourceType: type } = z
      .object({ source: z.string(), sourceType: sourceType.optional() })
      .parse(req.body);
    const id = workflowId(source, type);
    return inspectSource(
      client(),
      type === "app" ? { sourceType: type, webappId: id } : { workflowId: id },
    );
  });
  api.post("/definitions", async (req) => {
    const body = save.parse(req.body);
    const id = workflowId(remoteId(body), body.sourceType);
    const source =
      body.sourceType === "app"
        ? { sourceType: body.sourceType, webappId: id }
        : { workflowId: id };
    const graph = await inspectSource(client(), source);
    if (graph.signature !== body.signature)
      throw conflict(`远端${sourceLabel(body.sourceType)}已更新，请重新预览。`);
    if (graph.unsupportedFields?.length)
      throw new Error("AI 应用包含无法使用的参数，请检查预览。");
    if (
      new Set(body.fields.map((field) => field.slotId)).size !==
      body.fields.length
    )
      throw new Error("字段重复。");
    if (body.sourceType === "app" && body.fields.length !== graph.fields.length)
      throw new Error("请保留 AI 应用的所有参数。");
    const fields = body.fields.map((field) => {
      const original = graph.fields.find(
        (item) => item.slotId === field.slotId,
      );
      if (
        !original ||
        original.classType !== field.classType ||
        original.nodeId !== field.nodeId ||
        original.fieldName !== field.fieldName ||
        (field.kind !== original.kind &&
          (body.sourceType === "app" ||
            !(isMedia(field) && ["image", "text"].includes(original.kind))))
      )
        throw new Error("远端字段或字段类型不匹配。");
      const saved = {
        ...original,
        kind: field.kind,
        label: field.label,
        required:
          body.sourceType === "app" ? original.required : field.required,
        defaultValue: field.defaultValue,
      };
      if (saved.defaultValue !== undefined) {
        if (isMedia(field))
          throw new Error("图片请在画布上选择 Zora 素材或接线。");
        validateFieldValue({ ...saved, required: false }, saved.defaultValue);
      }
      return saved;
    });
    const storageKey = definitionKey(source);
    return db()
      .transaction(() => {
        const row = db()
          .prepare(
            "SELECT r.data,d.archived FROM rh_definitions d JOIN rh_revisions r ON r.id=d.id AND r.revision=d.revision WHERE d.workspace=? AND d.workflow_id=?",
          )
          .get(options.workspaceId, storageKey) as
          | Parameters<typeof readDefinition>[0]
          | undefined;
        const existing = row && readDefinition(row);
        if ((existing?.revision ?? 0) !== body.revision)
          throw conflict("定义已更新，请重新读取。");
        if (
          existing &&
          !existing.archived &&
          existing.name === body.name &&
          existing.signature === body.signature &&
          JSON.stringify(existing.fields) === JSON.stringify(fields)
        )
          return existing;
        const definition: Definition = {
          ...body,
          ...source,
          fields,
          id: existing?.id ?? randomUUID(),
          connectionId: connection.connectionId,
          archived: false,
          revision: body.revision + 1,
        };
        db()
          .prepare(
            "INSERT INTO rh_definitions(id,workspace,workflow_id,revision,archived) VALUES (?,?,?,?,0) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,archived=0",
          )
          .run(
            definition.id,
            options.workspaceId,
            storageKey,
            definition.revision,
          );
        db()
          .prepare("INSERT INTO rh_revisions(id,revision,data) VALUES (?,?,?)")
          .run(definition.id, definition.revision, JSON.stringify(definition));
        return definition;
      })
      .immediate();
  });
  api.post("/archive", async (req) => {
    const { id, revision } = z
      .object({ id: z.string().uuid(), revision: z.number().int() })
      .parse(req.body);
    if (
      !db()
        .prepare(
          "UPDATE rh_definitions SET archived=? WHERE workspace=? AND id=? AND revision=? AND archived=0",
        )
        .run(Date.now(), options.workspaceId, id, revision).changes
    )
      throw conflict("定义已更改。");
    return { ok: true };
  });
  api.post("/delete", async (req) => {
    const { id, revision } = z
      .object({ id: z.string().uuid(), revision: z.number().int().positive() })
      .parse(req.body);
    const database = db();
    database
      .transaction(() => {
        if (
          !database
            .prepare(
              "SELECT 1 FROM rh_definitions WHERE workspace=? AND id=? AND revision=?",
            )
            .get(options.workspaceId, id, revision)
        )
          throw conflict("定义已更改。");
        database.prepare("DELETE FROM rh_revisions WHERE id=?").run(id);
        if (
          !database
            .prepare(
              "DELETE FROM rh_definitions WHERE workspace=? AND id=? AND revision=?",
            )
            .run(options.workspaceId, id, revision).changes
        )
          throw conflict("定义已更改。");
      })
      .immediate();
    return { ok: true };
  });
}
