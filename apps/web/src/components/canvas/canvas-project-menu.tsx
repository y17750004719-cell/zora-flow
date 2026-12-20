"use client";
import { ZoraLogo } from "@/components/icons/zora-logo";
import { useToast } from "@/components/toast";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useCreateProject } from "@/hooks/use-create-project";
import { deleteProject } from "@/lib/server-api";
import {
  Copy,
  FolderOpen,
  Home,
  ImagePlus,
  Maximize2,
  Plus,
  Redo2,
  Save,
  Trash2,
  Undo2,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { DeleteProjectDialog } from "../delete-project-dialog";
export type CanvasMenuActions = {
  importImage: (file: File) => void;
  undo: () => void;
  redo: () => void;
  duplicate: () => void;
  fitAll: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  save?: () => Promise<void>;
  saveState?: string;
  addPreview?: () => void;
};
export function CanvasProjectMenu({
  accessToken,
  projectId,
  actions,
  beforeLeave,
}: {
  accessToken: string;
  projectId: string;
  actions: CanvasMenuActions;
  beforeLeave?: () => Promise<void>;
}) {
  const router = useRouter();
  const { error: toastError } = useToast();
  const { create: createNewProject } = useCreateProject();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const guard = async (action: () => unknown) => {
    try {
      await beforeLeave?.();
      await action();
    } catch (error) {
      toastError(error instanceof Error ? error.message : "操作失败，请重试。");
    }
  };
  const navigate = (path: string) => void guard(() => router.push(path));
  const handleDeleteProject = async (permanent: boolean) => {
    setDeleting(true);
    try {
      await deleteProject(accessToken, projectId, permanent);
      router.push("/projects");
    } catch (error) {
      toastError(error instanceof Error ? error.message : "项目删除失败");
    } finally {
      setConfirmingDelete(false);
      setDeleting(false);
    }
  };
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          className="flex items-center justify-center size-8 rounded-xl bg-card/80 backdrop-blur-sm shadow-sm border border-border hover:bg-card transition-colors cursor-pointer outline-none"
          aria-label="菜单"
        >
          <ZoraLogo className="size-5 text-foreground" />
        </DropdownMenuTrigger>

        <DropdownMenuContent align="start" sideOffset={6} className="w-56">
          {/* Group 1 — Navigation */}
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={() => navigate("/home")}>
              <Home className="size-4" />
              主页
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => navigate("/projects")}>
              <FolderOpen className="size-4" />
              项目库
            </DropdownMenuItem>
          </DropdownMenuGroup>

          <DropdownMenuSeparator />

          {/* Group 2 — Project actions */}
          <DropdownMenuGroup>
            <DropdownMenuItem
              onClick={() => void guard(() => createNewProject())}
            >
              <Plus className="size-4" />
              新建项目
            </DropdownMenuItem>
            <DropdownMenuItem
              variant="destructive"
              onClick={() => setConfirmingDelete(true)}
            >
              <Trash2 className="size-4" />
              删除当前项目
            </DropdownMenuItem>
          </DropdownMenuGroup>

          <DropdownMenuSeparator />

          {/* Group 3 — Canvas import */}
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={() => fileInputRef.current?.click()}>
              <ImagePlus className="size-4" />
              导入图片
            </DropdownMenuItem>
          </DropdownMenuGroup>

          <DropdownMenuSeparator />

          {actions.addPreview && (
            <DropdownMenuItem onClick={actions.addPreview}>
              <ImagePlus className="size-4" />
              图片预览
            </DropdownMenuItem>
          )}
          {/* Group 4 — Edit operations */}
          <DropdownMenuGroup>
            <DropdownMenuItem
              disabled={actions.canUndo === false}
              onClick={() => actions.undo()}
            >
              <Undo2 className="size-4" />
              撤销
              <DropdownMenuShortcut>⌘Z</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={actions.canRedo === false}
              onClick={() => actions.redo()}
            >
              <Redo2 className="size-4" />
              重做
              <DropdownMenuShortcut>⇧⌘Z</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={actions.duplicate}>
              <Copy className="size-4" />
              复制对象
              <DropdownMenuShortcut>⌘D</DropdownMenuShortcut>
            </DropdownMenuItem>
          </DropdownMenuGroup>

          <DropdownMenuSeparator />

          {/* Group 5 — View controls */}
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={() => actions.fitAll()}>
              <Maximize2 className="size-4" />
              显示画布所有元素
            </DropdownMenuItem>
          </DropdownMenuGroup>
          {actions.save && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() =>
                  void actions
                    .save?.()
                    .catch((error) =>
                      toastError(
                        error instanceof Error
                          ? error.message
                          : "保存失败，请重试。",
                      ),
                    )
                }
              >
                <Save className="size-4" />
                {actions.saveState === "saving"
                  ? "保存中"
                  : actions.saveState === "error"
                    ? "保存失败，点击重试"
                    : actions.saveState === "dirty"
                      ? "保存画布（未保存）"
                      : "保存画布"}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <DeleteProjectDialog
        open={confirmingDelete}
        deleting={deleting}
        onConfirm={handleDeleteProject}
        onCancel={() => setConfirmingDelete(false)}
      />

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file) actions.importImage(file);
          event.currentTarget.value = "";
        }}
      />
    </>
  );
}
