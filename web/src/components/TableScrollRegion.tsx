import type { ReactNode } from "react";
import { cn } from "@cloudflare/kumo/utils";

export function TableScrollRegion({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn("min-w-0 overflow-x-auto focus-visible:-outline-offset-2", className)}
      role="region"
      aria-label={label}
      tabIndex={0}
    >
      {children}
    </div>
  );
}
