const channelName = "zora:bot-profile";

function openChannel() {
  try {
    return typeof BroadcastChannel === "undefined"
      ? undefined
      : new BroadcastChannel(channelName);
  } catch {
    return undefined;
  }
}

export function notifyBotProfileChanged() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(channelName));
  const channel = openChannel();
  try {
    channel?.postMessage("changed");
  } catch {
    // Local subscribers have already been notified.
  } finally {
    channel?.close();
  }
}

export function subscribeBotProfileChanges(callback: () => void) {
  if (typeof window === "undefined") return () => {};
  const channel = openChannel();
  channel?.addEventListener("message", callback);
  window.addEventListener(channelName, callback);
  return () => {
    channel?.removeEventListener("message", callback);
    channel?.close();
    window.removeEventListener(channelName, callback);
  };
}
