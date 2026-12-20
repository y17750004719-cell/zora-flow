import type { WorkflowActionSource, WorkflowActions } from "@zora/shared";
import {
  fetchWorkspaceSettings,
  imageActionsChannel,
  updateWorkspaceSettings,
} from "./server-api";

let queue: Promise<unknown> = Promise.resolve();

export function saveGlobalImageAction(
  token: string,
  action: keyof WorkflowActions,
  source: WorkflowActionSource | undefined,
) {
  const save = async () => {
    const { settings } = await fetchWorkspaceSettings(token);
    const { settings: updated } = await updateWorkspaceSettings(token, {
      imageActions: { ...settings.imageActions, [action]: source },
    });
    if (typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel(imageActionsChannel);
      channel.postMessage(null);
      channel.close();
    }
    return updated.imageActions ?? {};
  };
  const next = queue
    .catch(() => undefined)
    .then(async () =>
      navigator.locks
        ? await navigator.locks.request(imageActionsChannel, save)
        : await save(),
    );
  queue = next;
  return next;
}
