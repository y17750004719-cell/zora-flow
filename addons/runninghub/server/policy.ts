import type { JobPolicy } from "@zora/addon-sdk";

export const workflowJobPolicy = {
  queue: "workflow_run_jobs",
  incrementAttempt: false,
  heartbeatSeconds: 30,
  visibilityTimeoutSeconds: 120,
  retrySignal: { code: "workflow_pending", defaultDelaySeconds: 5 },
  cancel: "remote-ack",
  failureMode: "retry",
} satisfies JobPolicy;
