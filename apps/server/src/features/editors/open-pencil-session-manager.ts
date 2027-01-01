import { randomUUID } from "node:crypto";
import type { OpenPencilDocument, StreamEvent } from "@zora/shared";
import type {
  RuntimeBaseOptions,
  RuntimeRunRecord,
} from "../../agent/runtime/base-types.js";
import type { OpenPencilCanvasTarget } from "../canvas/open-pencil-canvas-writer.js";
import type { SystemFontService } from "../fonts/system-font-service.js";
import {
  type OpenPencilNativeTool,
  openPencilAgentEngine,
} from "./open-pencil-agent-engine.js";
import {
  OpenPencilDocumentError,
  type OpenPencilDocumentService,
} from "./open-pencil-document-service.js";

type Entry = {
  document: OpenPencilDocument;
  engine: Awaited<ReturnType<typeof openPencilAgentEngine>>;
  dirty: boolean;
};

export class OpenPencilSessionManager {
  private readonly entries = new Map<string, Entry>();
  private pending: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(
    private readonly documents: OpenPencilDocumentService,
    private readonly root: string,
    private readonly userId: string,
    private readonly canvas: OpenPencilCanvasTarget,
    private readonly signal: AbortSignal,
    private readonly active: RuntimeRunRecord["activeDesignDocument"],
    private readonly onUpdate: (document: OpenPencilDocument) => void,
    private readonly systemFonts?: SystemFontService,
  ) {}

  private enqueue<T>(work: () => Promise<T>) {
    if (this.closed) return Promise.reject(new Error("设计回合已经结束。"));
    const result = this.pending.then(() => {
      this.signal.throwIfAborted();
      return work();
    });
    this.pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private project() {
    return this.documents.projectForCanvas(this.userId, this.canvas.canvasId);
  }

  private id(documentId?: string) {
    const id =
      documentId ??
      (this.active?.mode === "project-document"
        ? this.active.documentId
        : undefined);
    if (!id) throw new Error("请指定当前项目的 documentId。");
    return id;
  }

  private scoped(id: string) {
    const document = this.documents.getDocument(this.userId, id);
    if (document.projectId !== this.project())
      throw new Error("设计稿不属于当前画布的项目。");
    return document;
  }

  private async readSource(id: string) {
    this.scoped(id);
    const { document, stream } = await this.documents.openDocumentSource(
      this.userId,
      id,
    );
    const chunks: Buffer[] = [];
    try {
      for await (const chunk of stream) {
        this.signal.throwIfAborted();
        chunks.push(chunk);
      }
    } finally {
      stream.destroy();
    }
    return { document, bytes: Buffer.concat(chunks) };
  }

  private async load(id: string) {
    const cached = this.entries.get(id);
    if (cached) return cached;
    const { document, bytes } = await this.readSource(id);
    const engine = await openPencilAgentEngine(
      this.root,
      bytes,
      this.systemFonts,
    );
    const entry = { document, engine, dirty: false };
    this.entries.set(id, entry);
    return entry;
  }

  private assertRevision(id: string, expected: number, current: number) {
    if (expected !== current)
      throw new OpenPencilDocumentError(
        409,
        "revision_conflict",
        "设计稿已有新版本。可重新读取已保存的稿件，或将本轮修改另存为副本。",
        current,
        id,
      );
  }

  listDocuments() {
    return this.documents.listProjectDocuments(this.userId, this.project());
  }

  listLocalFonts(query: {
    query?: string | undefined;
    cjkOnly?: boolean | undefined;
    limit?: number | undefined;
  }) {
    return (
      this.systemFonts?.listFamilies({
        q: query.query,
        cjkOnly: query.cjkOnly ?? true,
        limit: query.limit ?? 30,
      }) ??
      Promise.resolve({
        total: 0,
        returned: 0,
        offset: 0,
        limit: query.limit ?? 30,
        families: [],
      })
    );
  }

  createDocument(title?: string) {
    return this.enqueue(async () => {
      const document = await this.documents.createBlankDocument(
        this.userId,
        this.project(),
        title,
        {
          awaitPreview: true,
          canvas: this.canvas,
          signal: this.signal,
        },
      );
      this.onUpdate(document);
      return document;
    });
  }

  duplicateDocument(
    documentId?: string,
    title?: string,
    fromCurrentSession = false,
  ) {
    return this.enqueue(async () => {
      const id = this.id(documentId);
      const original = this.scoped(id);
      const copyTitle = title ?? `${original.title.slice(0, 194)}（副本）`;
      const cached = fromCurrentSession ? this.entries.get(id) : undefined;
      const bytes = cached?.dirty
        ? await cached.engine.serialize(copyTitle)
        : (await this.readSource(id)).bytes;
      const document = await this.documents.importFigDocument(
        this.userId,
        original.projectId,
        copyTitle,
        bytes,
        { awaitPreview: true, canvas: this.canvas, signal: this.signal },
      );
      if (cached?.dirty && original.revision !== cached.document.revision) {
        this.entries.delete(id);
      }
      this.onUpdate(document);
      return document;
    });
  }

  execute(
    tool: OpenPencilNativeTool,
    documentId: string | undefined,
    input: Record<string, unknown>,
    image?: Buffer,
  ) {
    return this.enqueue(async () => {
      const id = this.id(documentId);
      const current = this.scoped(id);
      const entry = await this.load(id);
      if (tool.writes) {
        const expected =
          this.active?.mode === "project-document" &&
          this.active.documentId === id
            ? this.active.revision
            : entry.document.revision;
        this.assertRevision(id, expected, current.revision);
        this.assertRevision(id, entry.document.revision, current.revision);
      }
      const result = await entry.engine.execute(tool, input, image);
      if (tool.writes && !result.error) entry.dirty = true;
      return result;
    });
  }

  flushAll() {
    const flush = this.enqueue(async () => {
      const dirty = [...this.entries.values()].filter((entry) => entry.dirty);
      if (!dirty.length) return;
      const writes = [];
      for (const { document, engine } of dirty) {
        this.signal.throwIfAborted();
        writes.push({
          id: document.id,
          request: { baseRevision: document.revision, commitId: randomUUID() },
          bytes: await engine.serialize(document.title),
        });
      }
      const saved = await this.documents.saveAgentDocuments(
        this.userId,
        writes,
        {
          canvas: this.canvas,
          signal: this.signal,
        },
      );
      for (const document of saved) this.onUpdate(document);
    });
    this.closed = true;
    return flush;
  }

  async dispose() {
    this.closed = true;
    await this.pending;
    this.entries.clear();
  }
}

export function createOpenPencilSessions(
  options: RuntimeBaseOptions,
  run: RuntimeRunRecord,
  now: () => string,
  emit: (event: StreamEvent) => void,
) {
  const { openPencilDocuments } = options;
  const { canvasId, runId, userId } = run;
  const root = options.env.openPencilRoot;
  if (!openPencilDocuments || !canvasId || !userId || !root) return undefined;
  return new OpenPencilSessionManager(
    openPencilDocuments,
    root,
    userId,
    { canvasId, runId, visibleBounds: run.canvasVisibleBounds },
    run.controller.signal,
    run.activeDesignDocument,
    (document) => {
      const event = {
        type: "design_document.updated",
        runId,
        timestamp: now(),
        document,
      } as const;
      const sync = {
        type: "canvas.sync",
        runId,
        timestamp: event.timestamp,
      } as const;
      emit(event);
      emit(sync);
      if (!run.retainedForSocket)
        options.onDesignDocumentUpdated?.(canvasId, event, sync);
    },
    options.systemFonts,
  );
}

export function designFailure(error: unknown) {
  if (error instanceof OpenPencilDocumentError)
    return {
      error: error.message,
      code: error.code,
      statusCode: error.statusCode,
      currentRevision: error.currentRevision,
      documentId: error.documentId,
    };
  return {
    error: error instanceof Error ? error.message : "OpenPencil 操作失败。",
  };
}

export function designFlushFailed(
  runId: string,
  timestamp: string,
  error: unknown,
): StreamEvent {
  const { error: message, ...details } = designFailure(error);
  return {
    type: "run.failed",
    runId,
    timestamp,
    error: {
      code: "run_failed",
      message: `设计稿保存失败：${message}`,
      details,
    },
  };
}
