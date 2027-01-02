"use client";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useRef, useState } from "react";
import { sidebarNeutral } from "./sidebar-context";

export type SidebarDialogAction = {
  title: string;
} & (
  | { name: string; maxLength: number; submit: (name: string) => Promise<void> }
  | { description: string; confirmLabel: string; submit: () => Promise<void> }
);

export function SidebarNameDialog({
  action,
  onClose,
}: {
  action: SidebarDialogAction;
  onClose: () => void;
}) {
  const [value, setValue] = useState("name" in action ? action.name : "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const name = "name" in action ? action : null;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent
        className={cn(sidebarNeutral, "bg-popover")}
        initialFocus={name ? input : cancel}
        showCloseButton={false}
      >
        <form
          className="grid gap-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (saving || (name && !value.trim())) return;
            setSaving(true);
            setError(null);
            try {
              if (name) await name.submit(value.trim());
              else if ("confirmLabel" in action) await action.submit();
              onClose();
            } catch (cause) {
              setError(
                cause instanceof Error ? cause.message : "操作失败，请重试。",
              );
              setSaving(false);
            }
          }}
        >
          <DialogHeader>
            <DialogTitle className="break-words">{action.title}</DialogTitle>
            {"description" in action && (
              <DialogDescription>{action.description}</DialogDescription>
            )}
          </DialogHeader>
          {name && (
            <Input
              ref={input}
              aria-label="名称"
              value={value}
              maxLength={name.maxLength}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => setValue(event.target.value)}
              disabled={saving}
            />
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              ref={cancel}
              type="button"
              variant="outline"
              disabled={saving}
              onClick={onClose}
            >
              取消
            </Button>
            <Button
              type="submit"
              disabled={saving || (!!name && !value.trim())}
              className="bg-foreground text-background hover:bg-foreground/90"
            >
              {"confirmLabel" in action ? action.confirmLabel : "保存"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
