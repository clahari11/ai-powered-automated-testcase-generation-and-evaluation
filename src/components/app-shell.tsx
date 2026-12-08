import { Link, useRouterState } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import type { ReactNode } from "react";

const steps = [
  { to: "/", label: "1. Problem" },
  { to: "/refine", label: "2. Requirements" },
  { to: "/tests", label: "3. Tests" },
  { to: "/code", label: "4. Code" },
  { to: "/results", label: "5. Results" },
] as const;

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = useRouterState({
    select: (s) => s.location.pathname,
  });

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="sticky top-0 z-50 border-b border-border bg-background/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <Link to="/" className="flex items-center gap-3 text-foreground no-underline">
            <span className="grid size-9 place-items-center rounded-md bg-primary text-primary-foreground" aria-hidden="true">S2</span>
            <span>
              <span className="block text-sm font-semibold">Spec2Code</span>
              <span className="block text-xs text-muted-foreground">Problem → verified solution</span>
            </span>
          </Link>
          <nav aria-label="Workflow" className="flex max-w-full gap-1 overflow-x-auto">
            {steps.map((s) => {
              const active = pathname === s.to;

              return (
                <Link
                  key={s.to}
                  to={s.to}
                  aria-current={active ? "step" : undefined}
                  className={
                    "shrink-0 rounded-md px-3 py-2 text-xs font-medium transition-colors sm:text-sm " +
                    (active
                      ? "bg-primary/15 text-primary"
                      : "text-muted-foreground hover:bg-secondary hover:text-foreground")
                  }
                >
                  {s.label}
                </Link>
              );
            })}
            <Button asChild type="button" variant={pathname === "/compare" ? "secondary" : "ghost"} size="sm" className="shrink-0">
              <Link to="/compare">Compare</Link>
            </Button>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-7 sm:px-6 sm:py-10">{children}</main>
    </div>
  );
}
