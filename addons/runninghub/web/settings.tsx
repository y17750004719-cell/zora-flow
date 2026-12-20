"use client";

import { useEffect, useRef, useState } from "react";
import { connection } from "../addon.js";
import {
  type Definition,
  type Preview,
  type SourceType,
  definitionKey,
  remoteId,
  sourceLabel,
  workflowId,
} from "../workflow.js";
import { type ConfirmOptions, useFallbackConfirm } from "./confirm-dialog.js";
import { inputClass } from "./field-control.js";
import { WorkflowCards } from "./workflow-cards.js";
import { mapWorkflowFields } from "./workflow-draft.js";
import {
  type WorkflowDraft,
  WorkflowEditor,
  buttonClass,
} from "./workflow-editor.js";

export type WorkflowApi = <T>(path: string, body?: unknown) => Promise<T>;
type Props = {
  connections: readonly {
    hasKey: boolean;
    keyPreview: string;
    enabled: boolean;
    proxy?:
      | {
          mode: "inherit" | "direct" | "custom";
          url?: string | undefined;
          hasAuth?: boolean | undefined;
        }
      | undefined;
  }[];
  onSave: (
    values: {
      connectionId: string;
      baseUrl: string;
      enabled: boolean;
      apiKey?: string;
      clearApiKey?: boolean;
      proxy?:
        | { mode: "inherit" | "direct" | "custom"; url?: string | undefined }
        | undefined;
    }[],
  ) => Promise<void>;
  request: WorkflowApi;
  confirm?: (options: ConfirmOptions) => Promise<boolean>;
  ProviderProxyFields?: import("react").ComponentType<{
    connection: import("@zora/addon-sdk").AddonConnection & {
      hasKey: boolean;
      keyPreview: string;
      apiKey?: string | undefined;
    };
    onChange(proxy: {
      mode: "inherit" | "direct" | "custom";
      url?: string | undefined;
    }): void;
  }>;
};

type Catalog = { definitions: Definition[] };

export function SettingsForm({
  connections,
  onSave,
  request,
  confirm: hostConfirm,
  ProviderProxyFields,
}: Props) {
  const fallback = useFallbackConfirm();
  const confirming = useRef(false);
  const [hostConfirmOpen, setHostConfirmOpen] = useState(false);
  const confirmOpen = hostConfirm ? hostConfirmOpen : !!fallback.dialog;
  const editorTrigger = useRef<HTMLElement | null>(null);

  async function askConfirm(options: ConfirmOptions) {
    if (confirming.current) return false;
    confirming.current = true;
    if (hostConfirm) setHostConfirmOpen(true);
    try {
      return await (hostConfirm ?? fallback.confirm)(options);
    } finally {
      confirming.current = false;
      if (hostConfirm) setHostConfirmOpen(false);
    }
  }
  const c = connections[0];
  const [proxy, setProxy] = useState(c?.proxy ?? { mode: "inherit" as const });
  const [key, setKey] = useState("");
  const [definitions, setDefinitions] = useState<Definition[]>([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState<WorkflowDraft>();
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState<"reading" | "saving">();
  useEffect(() => {
    let current = true;
    request<Catalog>("definitions")
      .then(
        ({ definitions }) => {
          if (current) setDefinitions(definitions);
        },
        (err) => {
          if (current)
            setError(err instanceof Error ? err.message : "加载工作流失败。");
        },
      )
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [request]);

  async function action(
    phase: NonNullable<typeof busy>,
    fn: () => Promise<void>,
    done = "",
  ) {
    setBusy(phase);
    setStatus("");
    setError("");
    try {
      await fn();
      setStatus(done);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "操作失败。");
      if (
        phase === "saving" &&
        draft &&
        err &&
        typeof err === "object" &&
        "status" in err &&
        err.status === 409
      )
        setConflict(true);
      return false;
    } finally {
      setBusy(undefined);
    }
  }

  function inspect(
    source: string,
    type?: SourceType,
    previous?: WorkflowDraft,
  ) {
    if (!previous) {
      editorTrigger.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
    }
    return action("reading", async () => {
      const id = workflowId(source, type);
      const [preview, catalog] = await Promise.all([
        request<Preview>("preview", { source: id, sourceType: type }),
        request<Catalog>("definitions"),
      ]);
      setDefinitions(catalog.definitions);
      const saved = catalog.definitions.find(
        (item) => definitionKey(item) === definitionKey(preview),
      );
      const revision = saved?.revision ?? 0;
      const newerDefinition =
        previous &&
        (previous.revision !== revision || (!!saved?.archived && conflict));
      if (
        newerDefinition &&
        previous.dirty &&
        !(await askConfirm({
          title: "载入最新保存版本",
          description:
            "检测到更新的保存版本，载入后会丢弃本次未保存修改，确定继续吗？",
          confirmLabel: "继续载入",
          destructive: true,
        }))
      )
        return;
      const base = newerDefinition ? saved : (previous ?? saved);
      const { fields, changes } = mapWorkflowFields(
        preview,
        base?.fields ?? [],
        newerDefinition ? saved : (previous?.preview ?? saved),
      );
      if (newerDefinition)
        changes.unshift("已载入当前保存的版本，请核对后重新应用本次修改。");
      setDraft({
        preview,
        revision,
        fields,
        changes,
        name:
          base?.name ?? preview.title ?? `${sourceLabel(type)} ${id.slice(-6)}`,
        dirty: !!(
          !saved ||
          saved.archived ||
          (previous?.dirty && !newerDefinition) ||
          changes.length
        ),
      });
      setConflict(false);
    });
  }

  async function closeEditor() {
    if (
      draft?.dirty &&
      !(await askConfirm({
        title: "放弃未保存修改",
        description: "关闭后本次修改不会保存，确定关闭吗？",
        confirmLabel: "放弃并关闭",
        destructive: true,
      }))
    )
      return;
    setDraft(undefined);
    setConflict(false);
    setError("");
  }

  return (
    <div className="space-y-5">
      {fallback.dialog}
      <div className="space-y-5" inert={!!draft || confirmOpen}>
        <fieldset
          disabled={!!busy || !!draft}
          className="max-w-[760px] space-y-3 rounded-xl border border-border/80 bg-card p-5"
        >
          <h2 className="text-lg font-semibold">RunningHub</h2>
          {ProviderProxyFields && (
            <ProviderProxyFields
              connection={{
                ...connection,
                hasKey: c?.hasKey ?? false,
                keyPreview: c?.keyPreview ?? "",
                enabled: c?.enabled ?? false,
                models: [],
                proxy,
                apiKey: key,
              }}
              onChange={setProxy}
            />
          )}
          <label className="block max-w-lg text-sm font-medium">
            API 密钥
            <input
              type="password"
              autoComplete="new-password"
              name="runninghub-api-key"
              spellCheck={false}
              data-1p-ignore
              data-lpignore="true"
              className={`${inputClass} mt-1`}
              placeholder={c?.keyPreview || "输入 API 密钥"}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={buttonClass}
              disabled={!key && !c?.hasKey}
              onClick={() =>
                void action(
                  "saving",
                  async () => {
                    await onSave([
                      {
                        connectionId: connection.connectionId,
                        baseUrl: connection.baseUrl,
                        enabled: true,
                        ...(key ? { apiKey: key } : {}),
                        ...(proxy.mode !== "inherit" || c?.proxy
                          ? { proxy }
                          : {}),
                      },
                    ]);
                    setKey("");
                  },
                  "连接已保存。",
                )
              }
            >
              保存并启用
            </button>
            {!ProviderProxyFields && (
              <button
                type="button"
                className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50"
                disabled={!c?.enabled}
                onClick={() =>
                  void action(
                    "reading",
                    async () => {
                      await request("test", {});
                    },
                    "连接正常。",
                  )
                }
              >
                测试连接
              </button>
            )}
            {c?.hasKey && (
              <button
                type="button"
                className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50"
                onClick={() =>
                  void action(
                    "saving",
                    async () => {
                      await onSave([
                        {
                          connectionId: connection.connectionId,
                          baseUrl: connection.baseUrl,
                          enabled: false,
                          ...(proxy.mode !== "inherit" ? { proxy } : {}),
                          clearApiKey: true,
                        },
                      ]);
                      setKey("");
                    },
                    "已清除凭证。",
                  )
                }
              >
                清除凭证
              </button>
            )}
          </div>
        </fieldset>
        <WorkflowCards
          definitions={definitions}
          configured={!!(c?.enabled && c.hasKey)}
          loading={loading}
          busy={!!busy || !!draft}
          read={inspect}
          remove={async (definition) => {
            if (
              !(await askConfirm({
                title: `删除${sourceLabel(definition.sourceType)}`,
                description: `确定删除「${definition.name}」吗？画布上引用它的节点和工具来源绑定将无法继续运行它。`,
                confirmLabel: "删除",
                destructive: true,
              }))
            )
              return;
            void action(
              "saving",
              async () => {
                await request("delete", {
                  id: definition.id,
                  revision: definition.revision,
                });
                setDefinitions((items) =>
                  items.filter((item) => item.id !== definition.id),
                );
              },
              `${sourceLabel(definition.sourceType)}已删除。`,
            );
          }}
        />
        {!draft && error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {status && (
          <output className="block text-sm text-muted-foreground">
            {status}
          </output>
        )}
      </div>
      {draft && (
        <WorkflowEditor
          draft={draft}
          busy={busy}
          confirmOpen={confirmOpen}
          returnFocus={editorTrigger}
          error={error}
          conflict={conflict}
          update={(patch) => setDraft({ ...draft, ...patch, dirty: true })}
          refresh={() =>
            void inspect(
              remoteId(draft.preview),
              draft.preview.sourceType,
              draft,
            )
          }
          close={closeEditor}
          save={() =>
            void action(
              "saving",
              async () => {
                const saved = await request<Definition>("definitions", {
                  ...(draft.preview.sourceType === "app"
                    ? { sourceType: "app", webappId: draft.preview.webappId }
                    : { workflowId: draft.preview.workflowId }),
                  signature: draft.preview.signature,
                  revision: draft.revision,
                  name: draft.name.trim(),
                  fields: draft.fields.map((field) => ({
                    ...field,
                    label: field.label.trim(),
                  })),
                });
                setDefinitions((items) =>
                  items.some((item) => item.id === saved.id)
                    ? items.map((item) => (item.id === saved.id ? saved : item))
                    : [...items, saved],
                );
                setDraft(undefined);
              },
              `${sourceLabel(draft.preview.sourceType)}已保存。`,
            )
          }
        />
      )}
    </div>
  );
}
