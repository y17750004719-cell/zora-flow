"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type {
  ActivityMeta,
  ChatSessionSummary,
  ContentBlock,
} from "@zora/shared";
import type { ChatMessage as ChatMessageData } from "@zora/shared";
import {
  createSession,
  deleteSession as deleteSessionApi,
  fetchMessages,
  fetchSessions,
  updateSessionTitle,
} from "../lib/server-api";

// ── Types ────────────────────────────────────────────────────

export type Message = {
  id: string;
  clientKey?: string;
  role: "user" | "assistant";
  contentBlocks: ContentBlock[];
  pending?: boolean;
  createdAt?: string;
  startTime?: number; // Unix timestamp when run.started
  activityMeta?: ActivityMeta;
};

// ── LRU message cache ────────────────────────────────────────
// Limits memory usage by evicting the least-recently-accessed
// session's messages when the cache exceeds MAX_CACHED_SESSIONS.

const MAX_CACHED_SESSIONS = 10;

type CachedHistory = { messages: Message[]; before?: string | null };

type LRUMessageCache = {
  get(sessionId: string): CachedHistory | undefined;
  set(sessionId: string, history: CachedHistory): void;
  delete(sessionId: string): void;
};

function createLRUMessageCache(): LRUMessageCache {
  // Map preserves insertion order; we move accessed keys to the end.
  const cache = new Map<string, CachedHistory>();

  return {
    get(sessionId) {
      const value = cache.get(sessionId);
      if (value !== undefined) {
        // Move to end (most recently used)
        cache.delete(sessionId);
        cache.set(sessionId, value);
      }
      return value;
    },

    set(sessionId, history) {
      // Delete first so re-insert moves to end
      cache.delete(sessionId);
      cache.set(sessionId, history);

      // Evict oldest if over capacity
      if (cache.size > MAX_CACHED_SESSIONS) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) {
          cache.delete(oldest);
        }
      }
    },

    delete(sessionId) {
      cache.delete(sessionId);
    },
  };
}

// ── Helpers ──────────────────────────────────────────────────

export function mapServerMessages(
  serverMessages: ChatMessageData[],
): Message[] {
  return serverMessages.map((m) => {
    const blocks: ContentBlock[] = m.contentBlocks?.length
      ? m.contentBlocks
      : m.content
        ? [{ type: "text", text: m.content }]
        : [];
    // Persisted replies are final; live tool state arrives through stream events.
    const contentBlocks = blocks.map((block) =>
      block.type === "tool" && block.status === "running"
        ? {
            ...block,
            status: "completed" as const,
            outputSummary: "处理失败：历史工具调用未收到结果，请重新发起请求。",
          }
        : block,
    );
    return {
      id: m.id,
      role: m.role,
      createdAt: m.createdAt,
      contentBlocks,
      ...(m.activityMeta ? { activityMeta: m.activityMeta } : {}),
    };
  });
}

// ── Hook ─────────────────────────────────────────────────────

type UseChatSessionsOptions = {
  canvasId: string;
  accessToken: string;
  initialSessionId?: string | undefined;
  onSessionChange?: ((sessionId: string) => void) | undefined;
};

export function useChatSessions({
  canvasId,
  accessToken,
  initialSessionId,
  onSessionChange,
}: UseChatSessionsOptions) {
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [before, setBefore] = useState<string | null>(null);
  const [olderLoading, setOlderLoading] = useState(false);
  const [olderError, setOlderError] = useState(false);

  // Refs to avoid stale closures in callbacks
  const accessTokenRef = useRef(accessToken);
  accessTokenRef.current = accessToken;
  const activeSessionIdRef = useRef(activeSessionId);
  activeSessionIdRef.current = activeSessionId;
  const messageRequest = useRef(0);
  const requests = useRef<AbortController | null>(null);
  const loadingOlder = useRef<string | null>(null);
  useEffect(() => () => requests.current?.abort(), []);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const onSessionChangeRef = useRef(onSessionChange);
  onSessionChangeRef.current = onSessionChange;
  const initializedCanvasIdRef = useRef<string | null>(null);

  // LRU message cache (replaces unbounded Record)
  const msgCacheRef = useRef<LRUMessageCache>(createLRUMessageCache());

  // ── Update messages for a specific session ──
  // Always writes to cache; only syncs to React state if the session is visible.
  const updateSessionMessages = useCallback(
    (targetSessionId: string, updater: (prev: Message[]) => Message[]) => {
      const history = msgCacheRef.current.get(targetSessionId);
      const next = updater(history?.messages ?? []);
      msgCacheRef.current.set(targetSessionId, { ...history, messages: next });
      if (activeSessionIdRef.current === targetSessionId) {
        setMessages(next);
      }
    },
    [],
  );

  const setHistoryCursor = useCallback(
    (sessionId: string, cursor: string | null) => {
      const history = msgCacheRef.current.get(sessionId);
      msgCacheRef.current.set(sessionId, {
        messages: history?.messages ?? [],
        before: cursor,
      });
      if (activeSessionIdRef.current === sessionId) setBefore(cursor);
    },
    [],
  );

  const selectSession = useCallback((sessionId: string) => {
    messageRequest.current++;
    requests.current?.abort();
    requests.current = new AbortController();
    loadingOlder.current = null;
    activeSessionIdRef.current = sessionId;
    const history = msgCacheRef.current.get(sessionId);
    setActiveSessionId(sessionId);
    setMessages(history?.messages ?? []);
    setBefore(history?.before ?? null);
    setMessagesLoading(false);
    setOlderLoading(false);
    setOlderError(false);
  }, []);

  const loadMessages = useCallback(
    async (sessionId: string, { reload = false } = {}) => {
      const signal = requests.current?.signal;
      if (activeSessionIdRef.current !== sessionId || !signal || signal.aborted)
        return;
      const request = ++messageRequest.current;
      const existing = msgCacheRef.current.get(sessionId);
      const isCurrent = () =>
        !signal.aborted &&
        request === messageRequest.current &&
        activeSessionIdRef.current === sessionId;
      if (!reload) setMessagesLoading(true);
      try {
        const token = accessTokenRef.current;
        const page = await fetchMessages(
          token,
          sessionId,
          { limit: 40 },
          signal,
        );
        if (!isCurrent()) return;
        const latest = mapServerMessages(page.messages);
        const persisted =
          existing?.messages.filter((message) => message.createdAt) ?? [];
        const serverIds = new Set(latest.map(({ id }) => id));
        const tail = persisted.at(-1);
        const catchup: Message[] = [];
        if (
          reload &&
          page.nextCursor &&
          tail &&
          !persisted.some(({ id }) => serverIds.has(id))
        ) {
          let after: string | null = JSON.stringify([tail.createdAt, tail.id]);
          while (after && isCurrent()) {
            const next = await fetchMessages(
              token,
              sessionId,
              { after, limit: 40 },
              signal,
            );
            const mapped = mapServerMessages(next.messages);
            catchup.push(...mapped.filter(({ id }) => !serverIds.has(id)));
            if (
              mapped.some(({ id }) => serverIds.has(id)) ||
              next.nextCursor === after
            )
              break;
            after = next.nextCursor ?? null;
          }
        }
        if (!isCurrent()) return;
        updateSessionMessages(sessionId, (previous) => {
          const refreshed = new Map(
            [...catchup, ...latest].map((message) => [message.id, message]),
          );
          const first = previous.findIndex(({ id }) => refreshed.has(id));
          if (first >= 0) {
            const older = previous
              .slice(0, first)
              .filter((message) => message.createdAt);
            const olderIds = new Set(older.map(({ id }) => id));
            const remaining = previous.filter(
              ({ id }) => !refreshed.has(id) && !olderIds.has(id),
            );
            return [...older, ...refreshed.values(), ...remaining];
          }
          return [
            ...previous.filter((message) => message.createdAt),
            ...refreshed.values(),
            ...previous.filter((message) => !message.createdAt),
          ];
        });
        if (existing?.before === undefined || !reload)
          setHistoryCursor(sessionId, page.nextCursor ?? null);
      } catch (err) {
        if (isCurrent())
          console.warn("[chat] Failed to load session messages:", err);
      } finally {
        if (isCurrent()) setMessagesLoading(false);
      }
    },
    [setHistoryCursor, updateSessionMessages],
  );

  const loadOlder = useCallback(
    async (beforePrepend: () => void) => {
      const sessionId = activeSessionIdRef.current;
      const signal = requests.current?.signal;
      if (!sessionId || !signal || loadingOlder.current) return;
      const cursor = msgCacheRef.current.get(sessionId)?.before;
      if (!cursor) return;
      loadingOlder.current = sessionId;
      setOlderLoading(true);
      setOlderError(false);
      try {
        const page = await fetchMessages(
          accessTokenRef.current,
          sessionId,
          { before: cursor, limit: 40 },
          signal,
        );
        if (signal.aborted || activeSessionIdRef.current !== sessionId) return;
        const older = mapServerMessages(page.messages);
        if (older.length) {
          beforePrepend();
          updateSessionMessages(sessionId, (previous) => {
            const ids = new Set(previous.map(({ id }) => id));
            return [...older.filter(({ id }) => !ids.has(id)), ...previous];
          });
        }
        setHistoryCursor(sessionId, page.nextCursor ?? null);
      } catch (error) {
        if (!signal.aborted) {
          setOlderError(true);
          console.warn("[chat] Failed to load older messages:", error);
        }
      } finally {
        if (!signal.aborted) {
          loadingOlder.current = null;
          setOlderLoading(false);
        }
      }
    },
    [setHistoryCursor, updateSessionMessages],
  );

  const reloadMessages = useCallback(
    async (sessionId: string, messageId?: string) => {
      if (!messageId) return loadMessages(sessionId, { reload: true });
      const signal = requests.current?.signal;
      if (!signal || signal.aborted || activeSessionIdRef.current !== sessionId)
        return;
      try {
        const page = await fetchMessages(
          accessTokenRef.current,
          sessionId,
          { messageId },
          signal,
        );
        const reply = mapServerMessages(page.messages)[0];
        if (!reply || signal.aborted || reply.id !== messageId) return;
        updateSessionMessages(sessionId, (previous) => {
          if (previous.some(({ id }) => id === reply.id)) {
            return previous.map((message) =>
              message.id === reply.id ? reply : message,
            );
          }
          const index = previous.findIndex(
            ({ createdAt, id }) =>
              createdAt &&
              reply.createdAt &&
              (createdAt > reply.createdAt ||
                (createdAt === reply.createdAt && id > reply.id)),
          );
          return index < 0
            ? [...previous, reply]
            : [...previous.slice(0, index), reply, ...previous.slice(index)];
        });
      } catch (error) {
        if (!signal.aborted)
          console.warn("[chat] Failed to recover saved reply:", error);
      }
    },
    [loadMessages, updateSessionMessages],
  );

  // ── Load sessions on mount ──
  useEffect(() => {
    // Reflecting the selected session in the URL must not replace a live reply.
    if (
      initializedCanvasIdRef.current === canvasId &&
      initialSessionId === activeSessionIdRef.current
    )
      return;
    let cancelled = false;

    async function init() {
      const token = accessTokenRef.current;
      setSessionsLoading(true);
      try {
        const res = await fetchSessions(token, canvasId);
        if (cancelled) return;

        if (res.sessions.length > 0) {
          setSessions(res.sessions);
          const target = initialSessionId
            ? res.sessions.find(
                (s: ChatSessionSummary) => s.id === initialSessionId,
              )
            : res.sessions[0];
          if (!target) return;
          selectSession(target.id);
          await loadMessages(target.id);
          if (cancelled || activeSessionIdRef.current !== target.id) return;
          initializedCanvasIdRef.current = canvasId;
          onSessionChangeRef.current?.(target.id);
        } else {
          const created = await createSession(token, canvasId);
          if (cancelled) return;
          setSessions([created.session]);
          selectSession(created.session.id);
          initializedCanvasIdRef.current = canvasId;
          onSessionChangeRef.current?.(created.session.id);
        }
      } catch {
        // Session loading failed — remain in empty state
      } finally {
        if (!cancelled) setSessionsLoading(false);
      }
    }

    void init();
    return () => {
      cancelled = true;
      if (initializedCanvasIdRef.current !== canvasId) messageRequest.current++;
    };
    // Token refreshes do not reload sessions; the initial session URL does.
  }, [canvasId, initialSessionId, loadMessages, selectSession]);

  // ── Session switch ──
  const handleSelectSession = useCallback(
    async (sessionId: string) => {
      if (sessionId === activeSessionIdRef.current) return;
      if (streaming) setStreaming(false);
      const cached = msgCacheRef.current.get(sessionId);
      selectSession(sessionId);
      onSessionChangeRef.current?.(sessionId);
      if (cached?.before === undefined) await loadMessages(sessionId);
    },
    [loadMessages, selectSession, streaming],
  );

  // ── New chat ──
  const handleNewChat = useCallback(async () => {
    if (streaming) setStreaming(false);
    try {
      const res = await createSession(accessTokenRef.current, canvasId);
      setSessions((prev) => [res.session, ...prev]);
      selectSession(res.session.id);
      onSessionChangeRef.current?.(res.session.id);
    } catch {
      // Silently fail
    }
  }, [canvasId, selectSession, streaming]);

  // ── Delete session ──
  const handleDeleteSession = useCallback(
    async (sessionId: string) => {
      if (streaming || !sessionId) return;
      const token = accessTokenRef.current;
      const remaining = sessionsRef.current.filter((s) => s.id !== sessionId);

      if (remaining.length === 0) {
        try {
          const res = await createSession(token, canvasId);
          setSessions([res.session]);
          selectSession(res.session.id);
          onSessionChangeRef.current?.(res.session.id);
        } catch {
          return;
        }
      } else {
        setSessions(remaining);
        if (sessionId === activeSessionIdRef.current) {
          const next = remaining[0];
          if (!next) return;
          selectSession(next.id);
          onSessionChangeRef.current?.(next.id);
          void loadMessages(next.id);
        }
      }

      // Delete in background
      deleteSessionApi(token, sessionId).catch(() => {
        fetchSessions(token, canvasId)
          .then((res) => setSessions(res.sessions))
          .catch(() => {});
      });

      // Clean up cached messages for deleted session
      msgCacheRef.current.delete(sessionId);
    },
    [canvasId, loadMessages, selectSession, streaming],
  );

  // ── Auto-title first message ──
  const autoTitleSession = useCallback((text: string) => {
    const currentSessionId = activeSessionIdRef.current;
    if (!currentSessionId) return;
    const isFirstMessage = messagesRef.current.length === 0;
    if (!isFirstMessage) return;

    const title = text.length > 50 ? `${text.slice(0, 47)}...` : text;
    void updateSessionTitle(accessTokenRef.current, currentSessionId, title);
    setSessions((prev) =>
      prev.map((s) => (s.id === currentSessionId ? { ...s, title } : s)),
    );
  }, []);

  return {
    sessions,
    activeSessionId,
    activeSessionIdRef,
    messages,
    messagesRef,
    setMessages,
    sessionsLoading,
    messagesLoading,
    hasOlder: before !== null,
    olderLoading,
    olderError,
    loadOlder,
    streaming,
    setStreaming,
    updateSessionMessages,
    handleSelectSession,
    handleNewChat,
    handleDeleteSession,
    autoTitleSession,
    reloadMessages,
    accessTokenRef,
  };
}
