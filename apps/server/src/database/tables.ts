export const GROUPS: Record<string, string[]> = {
  profiles: ["profiles"],
  workspaces: ["workspaces", "workspace_settings"],
  projects: ["projects"],
  canvases: ["canvases"],
  "design-documents": ["design_documents"],
  chats: ["chat_sessions", "chat_messages", "agent_runs"],
  jobs: ["background_jobs", "queue_messages"],
  assets: ["asset_objects", "assets", "asset_references", "checkpoint_assets"],
  skills: ["skills", "skill_files", "workspace_skills"],
  "agent-checkpoints": ["agent_checkpoints"],
  "agent-store": ["agent_store"],
};
