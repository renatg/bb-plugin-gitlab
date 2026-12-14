import type { ReactElement } from "react";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { usePortalScopeProps } from "@/lib/portal-scope";

export const TooltipProvider = TooltipPrimitive.Provider;

export function Tooltip({ children, text }: { children: ReactElement; text: string }) {
  const scopeProps = usePortalScopeProps();

  return (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          {...scopeProps}
          sideOffset={6}
          collisionPadding={8}
          className="z-[60] max-w-xs break-words rounded-md border border-border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-sm"
        >
          {text}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}
