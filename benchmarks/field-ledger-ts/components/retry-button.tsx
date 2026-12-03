import type { ComponentProps } from "react";

export function RetryButton({ children = "Retry safely", ...props }: ComponentProps<"button">) {
  return (
    <button type="button" className="mutation-retry" {...props}>
      {children}
    </button>
  );
}
