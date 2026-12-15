import * as React from "react";

export interface SkeletonProps extends React.HTMLAttributes<HTMLDivElement> {
  label?: string;
}

export function Skeleton({ className = "", label, ...props }: SkeletonProps) {
  return (
    <div
      role={label ? "status" : undefined}
      aria-label={label}
      aria-busy={label ? true : undefined}
      aria-hidden={label ? undefined : true}
      className={`animate-pulse rounded-md bg-muted ${className}`.trim()}
      {...props}
    />
  );
}

export default Skeleton;
