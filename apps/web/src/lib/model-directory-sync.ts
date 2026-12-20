export const modelDirectoryChannel = "zora:model-directory";

let receiver: BroadcastChannel | undefined;
let subscribers = 0;
let revision = 0;

function openChannel() {
  try {
    if (typeof BroadcastChannel !== "undefined")
      return new BroadcastChannel(modelDirectoryChannel);
  } catch {
    // The same-page event still works when cross-tab messaging is blocked.
  }
}

function dispatchChange() {
  revision++;
  window.dispatchEvent(new Event(modelDirectoryChannel));
}

// A directory read started before a settings save can still be in flight.
export function modelDirectoryRevision(): number {
  return revision;
}

export function notifyModelDirectoryChanged(): void {
  if (typeof window === "undefined") return;
  dispatchChange();
  // Sharing the receiver prevents a broadcast from redelivering locally.
  const temporary = receiver ? undefined : openChannel();
  try {
    (receiver ?? temporary)?.postMessage(null);
  } catch {
    // A transport failure must not turn a successful save into a failed one.
  } finally {
    temporary?.close();
  }
}

export function subscribeModelDirectoryChanges(
  listener: () => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  if (subscribers++ === 0) {
    receiver = openChannel();
    receiver?.addEventListener("message", dispatchChange);
  }
  const onChange = () => listener();
  let active = true;
  window.addEventListener(modelDirectoryChannel, onChange);
  return () => {
    if (!active) return;
    active = false;
    window.removeEventListener(modelDirectoryChannel, onChange);
    if (--subscribers === 0) {
      receiver?.close();
      receiver = undefined;
    }
  };
}
