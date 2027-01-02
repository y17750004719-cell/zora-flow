"use client";

const channelName = "zora:project-tree";

export function notifyProjectTreeChanged() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(channelName));
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(channelName);
    try {
      channel.postMessage("changed");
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
  channel?.addEventListener("message", onChange);
  return () => {
    window.removeEventListener(channelName, onChange);
    channel?.close();
  };
}
