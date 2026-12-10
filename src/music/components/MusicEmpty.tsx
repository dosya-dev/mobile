import type { ReactNode } from "react";
import type { IconName } from "@/ui/Icon";
import { EmptyState, ErrorState, type EmptyStateAction } from "@/ui/EmptyState";

/**
 * Music's empty and failed-load state: a thin wrapper over the shared
 * EmptyState (src/ui/EmptyState.tsx) with song-row cards. With `onRetry` it
 * is the failed-load variant (red badge, "Try again"); an
 * `alert-circle-outline` icon also draws the badge. `compact` for a section
 * inside a screen (the Music home's shelves) or a sheet.
 */
export function MusicEmpty({
  testID,
  icon = "musical-notes",
  title,
  description,
  children,
  primary,
  onRetry,
  compact,
  fill,
  inset,
}: {
  testID?: string;
  icon?: IconName;
  title: string;
  description?: string;
  children?: ReactNode;
  primary?: EmptyStateAction;
  /** A failed load: draws the error variant with Try again wired to this. */
  onRetry?: () => void;
  compact?: boolean;
  fill?: boolean;
  inset?: boolean;
}) {
  const errorIcon = icon === "alert-circle-outline";
  if (onRetry) {
    return (
      <ErrorState
        testID={testID}
        icon={errorIcon ? "musical-notes" : icon}
        cards="rows"
        title={title}
        body={description}
        onRetry={onRetry}
        compact={compact}
        fill={fill}
        inset={inset}
      >
        {children}
      </ErrorState>
    );
  }
  return (
    <EmptyState
      testID={testID}
      icon={icon}
      cards="rows"
      error={errorIcon}
      title={title}
      body={description}
      primary={primary}
      compact={compact}
      fill={fill}
      inset={inset}
    >
      {children}
    </EmptyState>
  );
}
