// Adapted from stablyai/orca (src/renderer/src/components/settings/accounts/sortable-account-rows.tsx @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical } from "lucide-react";
import type { ReactNode } from "react";

export function SortableAccountRows<T extends { id: string }>({
  accounts,
  saving,
  onMove,
  render,
}: {
  accounts: readonly T[];
  saving: boolean;
  onMove: (ids: string[]) => void;
  render: (
    account: T,
    handle: ReactNode,
    moveUp?: () => void,
    moveDown?: () => void,
  ) => ReactNode;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  const ids = accounts.map((account) => account.id);
  const move = (from: number, to: number) => {
    if (!saving && from >= 0 && to >= 0 && from !== to && to < ids.length)
      onMove(arrayMove(ids, from, to));
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={({ active, over }) => {
        if (over)
          move(ids.indexOf(String(active.id)), ids.indexOf(String(over.id)));
      }}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        {accounts.map((account, index) => (
          <SortableRow key={account.id} id={account.id} saving={saving}>
            {(handle) =>
              render(
                account,
                handle,
                index > 0 ? () => move(index, index - 1) : undefined,
                index < ids.length - 1
                  ? () => move(index, index + 1)
                  : undefined,
              )
            }
          </SortableRow>
        ))}
      </SortableContext>
    </DndContext>
  );
}
function SortableRow({
  id,
  saving,
  children,
}: {
  id: string;
  saving: boolean;
  children: (handle: ReactNode) => ReactNode;
}) {
  const {
    setNodeRef,
    setActivatorNodeRef,
    attributes,
    listeners,
    transform,
    transition,
    isDragging,
  } = useSortable({ id, disabled: saving });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={isDragging ? "relative z-10 opacity-80" : undefined}
    >
      {children(
        <button
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          type="button"
          className="touch-none cursor-grab p-1 text-muted-foreground"
          aria-label={`调整 ${id} 的优先级`}
        >
          <GripVertical className="size-4" />
        </button>,
      )}
    </div>
  );
}
