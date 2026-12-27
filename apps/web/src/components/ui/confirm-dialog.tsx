"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export type ConfirmDialogOptions = {
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  neutral?: boolean;
};

export function ConfirmDialog({
  options,
  onResolve,
}: {
  options: ConfirmDialogOptions | null;
  onResolve: (confirmed: boolean) => void;
}) {
  return (
    <Dialog
      open={options !== null}
      onOpenChange={(open) => {
        if (!open) onResolve(false);
      }}
    >
      {options && (
        <DialogContent
          showCloseButton
          className={options.neutral ? "z-[9999]" : undefined}
        >
          <DialogHeader>
            <DialogTitle className="break-words">{options.title}</DialogTitle>
            {options.description && (
              <DialogDescription className="break-words">
                {options.description}
              </DialogDescription>
            )}
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => onResolve(false)}>
              {options.cancelLabel ?? "取消"}
            </Button>
            <Button
              variant={options.destructive ? "destructive" : "default"}
              className={
                options.neutral
                  ? "bg-foreground text-background hover:bg-foreground/90"
                  : undefined
              }
              onClick={() => onResolve(true)}
            >
              {options.confirmLabel ?? "确认"}
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}

export function useConfirmDialog() {
  const [options, setOptions] = useState<ConfirmDialogOptions | null>(null);
  const pending = useRef<((confirmed: boolean) => void) | null>(null);

  const resolve = useCallback((confirmed: boolean) => {
    const settle = pending.current;
    if (!settle) return;
    pending.current = null;
    setOptions(null);
    settle(confirmed);
  }, []);

  useEffect(
    () => () => {
      const settle = pending.current;
      pending.current = null;
      settle?.(false);
    },
    [],
  );

  const confirm = useCallback((next: ConfirmDialogOptions) => {
    pending.current?.(false);
    return new Promise<boolean>((settle) => {
      pending.current = settle;
      setOptions(next);
    });
  }, []);

  return {
    confirm,
    dialog: <ConfirmDialog options={options} onResolve={resolve} />,
  };
}
