// Adapted from zhengxinlan1995-code/Atelier-Canvas@7119127ddabfbdb87dcce78c0bacb833fa6b9521 (MIT License, Copyright (c) 2026 桥豆麻衣酱工作室).
export function createCanvasAgentWriteLock() {
  let writeDepth = 0;
  let pending = false;
  return {
    beginWrite() {
      writeDepth++;
    },
    endWrite() {
      if (writeDepth > 0) writeDepth--;
    },
    isWriting() {
      return writeDepth > 0;
    },
    markPending() {
      pending = true;
    },
    clearPending() {
      pending = false;
    },
    isLive() {
      return writeDepth === 0 && !pending;
    },
    reset() {
      writeDepth = 0;
      pending = false;
    },
  };
}
