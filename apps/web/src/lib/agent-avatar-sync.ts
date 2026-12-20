import {
  type AgentAvatarConfig,
  DEFAULT_AGENT_AVATAR_CONFIG,
  normalizeAgentAvatarConfig,
} from "@zora/shared";
import {
  legacyStorageKey,
  readMigratedStorageItem,
  writeMigratedStorageItem,
} from "./legacy-storage";
import { updateWorkspaceSettings } from "./server-api";

export const AGENT_AVATAR_CHANNEL = "zora:agent-avatar";
const cacheKey = "zora:agent-avatar-cache:v1";
const legacyCacheKey = legacyStorageKey(cacheKey);
let saveQueue: Promise<unknown> = Promise.resolve();
let receiver: BroadcastChannel | undefined;
let subscriberCount = 0;

type AvatarMessage =
  | { kind: "avatar"; config: AgentAvatarConfig }
  | { kind: "reset-position" };

function getChannel() {
  try {
    return typeof BroadcastChannel === "undefined"
      ? undefined
      : new BroadcastChannel(AGENT_AVATAR_CHANNEL);
  } catch {
    return undefined;
  }
}

export function readCachedAgentAvatar(): AgentAvatarConfig {
  try {
    const raw = readMigratedStorageItem(cacheKey, legacyCacheKey);
    return raw
      ? normalizeAgentAvatarConfig(JSON.parse(raw))
      : DEFAULT_AGENT_AVATAR_CONFIG;
  } catch {
    return DEFAULT_AGENT_AVATAR_CONFIG;
  }
}

export function writeCachedAgentAvatar(config: AgentAvatarConfig) {
  try {
    writeMigratedStorageItem(cacheKey, legacyCacheKey, JSON.stringify(config));
  } catch {
    // Settings remain available from the server when browser storage is blocked.
  }
}

function publish(message: AvatarMessage) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(AGENT_AVATAR_CHANNEL, { detail: message }),
  );
  let temporary: BroadcastChannel | undefined;
  try {
    temporary = receiver ? undefined : getChannel();
    (receiver ?? temporary)?.postMessage(message);
  } catch {
    // A successful save should not fail because cross-tab messaging is unavailable.
  } finally {
    temporary?.close();
  }
}

export function saveGlobalAgentAvatar(
  token: string,
  config: AgentAvatarConfig,
) {
  const next = saveQueue
    .catch(() => undefined)
    .then(async () => {
      const persist = async () => {
        const result = await updateWorkspaceSettings(token, {
          agentAvatar: config,
        });
        if (result?.settings?.agentAvatar?.size === undefined) {
          throw new Error(
            "当前服务不支持头像设置保存。请更新并重启 API 服务后重试。",
          );
        }
        const saved = normalizeAgentAvatarConfig(result.settings.agentAvatar);
        writeCachedAgentAvatar(saved);
        publish({ kind: "avatar", config: saved });
        return saved;
      };
      return navigator.locks
        ? navigator.locks.request(AGENT_AVATAR_CHANNEL, persist)
        : persist();
    });
  saveQueue = next;
  return next;
}

export function broadcastAgentBotPositionReset() {
  publish({ kind: "reset-position" });
}

export function subscribeAgentAvatarChanges(handlers: {
  onAvatar?: (config: AgentAvatarConfig) => void;
  onResetPosition?: () => void;
}) {
  if (typeof window === "undefined") return () => {};
  if (subscriberCount++ === 0) {
    receiver = getChannel();
  }
  function dispatch(message: AvatarMessage) {
    if (message.kind === "avatar") {
      writeCachedAgentAvatar(message.config);
      handlers.onAvatar?.(message.config);
    } else handlers.onResetPosition?.();
  }
  function onMessage(event: MessageEvent<AvatarMessage>) {
    dispatch(event.data);
  }
  const onWindowMessage = (event: Event) => {
    const message = (event as CustomEvent<AvatarMessage>).detail;
    if (message) dispatch(message);
  };
  receiver?.addEventListener("message", onMessage);
  window.addEventListener(AGENT_AVATAR_CHANNEL, onWindowMessage);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    receiver?.removeEventListener("message", onMessage);
    window.removeEventListener(AGENT_AVATAR_CHANNEL, onWindowMessage);
    if (--subscriberCount === 0) {
      receiver?.close();
      receiver = undefined;
    }
  };
}
