"use client";

const channelName = "zora:project-tree";
// Separate BroadcastChannel instances in this tab can receive our own posts.
const tabSource = Math.random().toString(36);

export function notifyProjectTreeChanged() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(channelName));
  broadcastProjectTreeChanged();
}

export function broadcastProjectTreeChanged() {
  if (typeof window === "undefined") return;
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(channelName);
    try {
      channel.postMessage(tabSource);
    } finally {
      channel.close();
    }
  }
}

export function subscribeProjectTreeChanges(onChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(channelName, onChange);
  const channel =
    typeof BroadcastChannel === "undefined"
      ? null
      : new BroadcastChannel(channelName);
  channel?.addEventListener("message", (event) => {
    if (event.data !== tabSource) onChange();
  });
  return () => {
    window.removeEventListener(channelName, onChange);
    channel?.close();
  };
}
