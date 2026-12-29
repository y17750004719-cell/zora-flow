"use client";

import type { ReactNode } from "react";

import { PageTransition } from "@/components/page-transition";

export default function WorkspaceLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <div className="relative h-full">
      <PageTransition>{children}</PageTransition>
    </div>
  );
}
