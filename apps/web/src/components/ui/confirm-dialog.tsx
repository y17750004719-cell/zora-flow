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
  alternateLabel?: string;
  destructive?: boolean;
  neutral?: boolean;
};

type ConfirmDecision = boolean | "alternate";

export function ConfirmDialog({
  options,
  onResolve,
}: {
  options: ConfirmDialogOptions | null;
  onResolve: (confirmed: ConfirmDecision) => void;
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
          className={
            options.neutral ? "z-[9999] [--ring:var(--foreground)]" : undefined
          }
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
            {options.alternateLabel && (
              <Button variant="outline" onClick={() => onResolve("alternate")}>
                {options.alternateLabel}
              </Button>
            )}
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
  const pending = useRef<((confirmed: ConfirmDecision) => void) | null>(null);

  const resolve = useCallback((confirmed: ConfirmDecision) => {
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

  const confirmWithAlternate = useCallback((next: ConfirmDialogOptions) => {
    pending.current?.(false);
    return new Promise<ConfirmDecision>((settle) => {
      pending.current = settle;
      setOptions(next);
    });
  }, []);

  const confirm = useCallback(
    async (next: ConfirmDialogOptions) =>
      (await confirmWithAlternate(next)) === true,
    [confirmWithAlternate],
  );
  return {
    confirm,
    confirmWithAlternate,
    dialog: <ConfirmDialog options={options} onResolve={resolve} />,
  };
}
