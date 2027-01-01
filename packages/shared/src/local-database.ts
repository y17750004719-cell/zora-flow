export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type Database = {
  public: {
    Tables: {
      agent_runs: {
        Row: {
          completed_at: string | null;
          created_at: string;
          error_code: string | null;
          error_message: string | null;
          id: string;
          model: string | null;
          performance: Json | null;
          session_id: string;
          status: string;
          thread_id: string;
          usage: Json | null;
        };
      };
      design_documents: {
        Row: {
          id: string;
          workspace_id: string;
          project_id: string;
          app_id: string;
          title: string;
          source_asset_id: string;
          preview_asset_id: string | null;
          preview_revision: number | null;
          revision: number;
          last_commit_id: string | null;
          editor_version: string;
          created_by: string;
          created_at: string;
          updated_at: string;
          deleted_at: string | null;
        };
      };
      asset_objects: {
        Row: {
          bucket: string;
          byte_size: number | null;
          created_at: string;
          created_by: string | null;
          id: string;
          mime_type: string | null;
          object_path: string;
          orphaned_at: string | null;
          project_id: string | null;
          workspace_id: string;
        };
      };
      assets: {
        Row: {
          created_at: string;
          created_by: string | null;
          height: number | null;
          id: string;
          mime_type: string | null;
          model: string | null;
          parent_asset_id: string | null;
          project_id: string | null;
          prompt: string | null;
          title: string | null;
          updated_at: string;
          url: string;
          version: number;
          width: number | null;
          workspace_id: string;
        };
      };
      background_jobs: {
        Row: {
          attempt_count: number;
          canceled_at: string | null;
          canvas_id: string | null;
          completed_at: string | null;
          created_at: string;
          created_by: string;
          download_completed_at: string | null;
          error_code: string | null;
          error_message: string | null;
          failed_at: string | null;
          generation_completed_at: string | null;
          generation_started_at: string | null;
          id: string;
          job_type: Database["public"]["Enums"]["background_job_type"];
          max_attempts: number;
          payload: Json;
          project_id: string | null;
          queue_name: string;
          result: Json | null;
          session_id: string | null;
          started_at: string | null;
          status: Database["public"]["Enums"]["background_job_status"];
          thread_id: string | null;
          updated_at: string;
          vendor_name: string | null;
          vendor_output: Json | null;
          vendor_prediction_created_at: string | null;
          vendor_prediction_id: string | null;
          workspace_id: string;
        };
      };
      canvases: {
        Row: {
          canvas_type: string;
          content: Json;
          created_at: string;
          created_by: string | null;
          id: string;
          is_primary: boolean;
          name: string;
          project_id: string;
          updated_at: string;
          version: number;
        };
      };
      chat_messages: {
        Row: {
          activity_meta?: Json | null;
          content: string;
          content_blocks: Json | null;
          created_at: string;
          id: string;
          role: string;
          session_id: string;
          tool_activities: Json | null;
        };
      };
      chat_sessions: {
        Row: {
          agent_engine?: string | null;
          agent_account_id?: string | null;
          external_session_id?: string | null;
          builtin_handoff_after?: string | null;
          agent_model?: string | null;
          reasoning_effort?: string | null;
          canvas_id: string;
          created_at: string;
          created_by: string | null;
          id: string;
          thread_id: string | null;
          title: string;
          updated_at: string;
        };
      };
      profiles: {
        Row: {
          avatar_url: string | null;
          created_at: string;
          display_name: string | null;
          email: string | null;
          id: string;
          updated_at: string;
        };
      };
      projects: {
        Row: {
          archived_at: string | null;
          created_at: string;
          created_by: string | null;
          description: string | null;
          id: string;
          name: string;
          slug: string;
          thumbnail_path: string | null;
          updated_at: string;
          workspace_id: string;
        };
      };
      skill_files: {
        Row: {
          content: string;
          created_at: string;
          file_path: string;
          id: string;
          mime_type: string;
          skill_id: string;
          updated_at: string;
        };
      };
      skills: {
        Row: {
          author: string;
          category: string;
          created_at: string;
          created_by: string | null;
          description: string;
          icon_name: string | null;
          id: string;
          is_featured: boolean;
          license: string | null;
          metadata: Json | null;
          name: string;
          package_name: string | null;
          skill_content: string;
          slug: string;
          source: string;
          source_url: string | null;
          updated_at: string;
          version: string;
        };
      };
      workspace_settings: {
        Row: {
          created_at: string;
          default_model: string;
          image_actions?: Json | null;
          agent_avatar?: Json | null;
          design_apps?: Json | null;
          updated_at: string;
          workspace_id: string;
        };
      };
      workspace_skills: {
        Row: {
          config: Json | null;
          enabled: boolean;
          id: string;
          installed_at: string;
          installed_by: string | null;
          skill_id: string;
          workspace_id: string;
        };
      };
      workspaces: {
        Row: {
          created_at: string;
          id: string;
          name: string;
          owner_user_id: string;
          type: Database["public"]["Enums"]["workspace_type"];
          updated_at: string;
        };
      };
    };
    Functions: {
      bootstrap_local_viewer: { Args: never; Returns: Json };
      create_job_and_enqueue: {
        Args: {
          p_strict_idempotency?: boolean;
          p_idempotency_key?: string;
          p_canvas_id: string | null;
          p_created_by: string;
          p_job_type: Database["public"]["Enums"]["background_job_type"];
          p_payload: Json;
          p_project_id: string | null;
          p_queue_name: string;
          p_session_id: string | null;
          p_thread_id: string | null;
          p_workspace_id: string;
        };
        Returns: {
          attempt_count: number;
          canceled_at: string | null;
          canvas_id: string | null;
          completed_at: string | null;
          created_at: string;
          created_by: string;
          error_code: string | null;
          error_message: string | null;
          failed_at: string | null;
          id: string;
          job_type: Database["public"]["Enums"]["background_job_type"];
          max_attempts: number;
          payload: Json;
          project_id: string | null;
          queue_name: string;
          result: Json | null;
          session_id: string | null;
          started_at: string | null;
          status: Database["public"]["Enums"]["background_job_status"];
          thread_id: string | null;
          updated_at: string;
          workspace_id: string;
        }[];
      };
      create_project_with_canvas_local: {
        Args: {
          p_canvas_type?: "workflow";
          p_canvas_content?: Json;
          p_canvas_name?: string;
          p_description?: string;
          p_name: string;
          p_slug: string;
          p_user_id: string;
          p_workspace_id: string;
        };
        Returns: Json;
      };
      increment_job_attempt: {
        Args: { p_job_id: string };
        Returns: {
          attempt_count: number;
          max_attempts: number;
        }[];
      };
    };
    Enums: {
      background_job_status:
        | "queued"
        | "running"
        | "succeeded"
        | "failed"
        | "canceled"
        | "dead_letter";
      background_job_type:
        | "image_generation"
        | "video_generation"
        | "workflow_run"
        | "code_execution"
        | "midjourney_generation";
      workspace_type: "personal" | "team";
    };
  };
};
