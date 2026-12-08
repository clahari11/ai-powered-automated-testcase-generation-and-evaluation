import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/routes/refine";
import { useSpec2Code, type Json, type TestCase } from "@/lib/spec2code-store";
import { useState } from "react";

export const Route = createFileRoute("/tests")({
  head: () => ({
    meta: [
      { title: "Review Test Cases — Spec2Code" },
      { name: "description", content: "Inspect and edit the inputs and expected outputs for each test case." },
      { property: "og:title", content: "Review Test Cases — Spec2Code" },
      { property: "og:description", content: "Edit and verify test cases before writing code." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: TestsPage,
});

function tryParse(text: string): { ok: true; value: Json } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function TestsPage() {
  const navigate = useNavigate();
  const { problem, tests, setTests } = useSpec2Code();

  if (!problem) {
    return (
      <AppShell>
        <EmptyState message="Start by entering a problem on the home page." to="/" cta="Go home" />
      </AppShell>
    );
  }

  function update<K extends keyof TestCase>(i: number, key: K, value: TestCase[K]) {
    const next = [...tests];
    const current = next[i];
    if (!current) return;
    next[i] = { ...current, [key]: value };
    setTests(next);
  }
  function remove(i: number) {
    setTests(tests.filter((_, idx) => idx !== i));
  }
  function add() {
    setTests([...tests, { description: "New case", input: [], expectedOutput: null }]);
  }

  return (
    <AppShell>
      <div className="mb-8 flex items-center justify-between rounded-md border border-border/50 bg-card p-6 shadow-xl">
        <div>
          <h1 className="text-3xl font-bold">Test cases</h1>
          <p className="text-sm text-muted-foreground">
            Inputs and expected values are JSON.{" "}
            <code className="rounded bg-secondary px-1">"Error"</code> as expected output means the
            code should throw.
          </p>
        </div>
        <Button type="button"
          onClick={add}
          className="rounded-md border border-primary/30 bg-primary/10 px-5 py-3 text-sm font-medium text-primary transition-all duration-300 hover:scale-105 hover:bg-primary/20 hover:shadow-lg hover:shadow-primary/20"
        >
          + Add test
        </Button>
      </div>

      <div className="overflow-x-auto rounded-md border border-border/50 bg-card shadow-2xl">
        <table className="w-full min-w-[780px] text-sm">
          <thead className="bg-primary/10 text-xs font-semibold uppercase tracking-widest text-primary">
            <tr>
              <th className="px-4 py-3 text-left">Test Description</th>
              <th className="px-4 py-3 text-left">Input</th>
              <th className="px-4 py-3 text-left">Expected Output</th>
              <th className="px-2 py-3" />
            </tr>
          </thead>
          <tbody>
            {tests.map((t, i) => (
              <TestRow
                key={i}
                test={t}
                onDescription={(v) => update(i, "description", v)}
                onInput={(v) => update(i, "input", v)}
                onExpected={(v) => update(i, "expectedOutput", v)}
                onRemove={() => remove(i)}
              />
            ))}
            {tests.length === 0 && (
              <tr>
                <td colSpan={4} className="px-4 py-12 text-center text-base text-muted-foreground">
                  No tests yet. Click "Add test".
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="mt-6 flex justify-end gap-2">
        <Button type="button"
          onClick={() => navigate({ to: "/refine" })}
          variant="outline"
          className="px-6 py-3 text-sm font-medium"
        >
          ← Back
        </Button>
        <Button type="button"
          onClick={() => navigate({ to: "/code" })}
          disabled={tests.length === 0}
          size="lg"
          className="text-sm font-semibold shadow-lg hover:shadow-primary/20"
        >
          Continue to code →
        </Button>
      </div>
    </AppShell>
  );
}

function TestRow({
  test,
  onDescription,
  onInput,
  onExpected,
  onRemove,
}: {
  test: TestCase;
  onDescription: (v: string) => void;
  onInput: (v: Json[]) => void;
  onExpected: (v: Json) => void;
  onRemove: () => void;
}) {
  const [inputStr, setInputStr] = useState(JSON.stringify(test.input));
  const [expectedStr, setExpectedStr] = useState(JSON.stringify(test.expectedOutput));
  const [inputErr, setInputErr] = useState(false);
  const [expectedErr, setExpectedErr] = useState(false);

  return (
    <tr className="border-t border-border transition-colors duration-300 hover:bg-primary/5">
      <td className="px-4 py-3">
        <input
          value={test.description}
          onChange={(e) => onDescription(e.target.value)}
          className="w-full rounded-md border border-border bg-background px-4 py-3 outline-none transition-all duration-300 focus:border-primary focus:ring-2 focus:ring-ring/20"
        />
      </td>
      <td className="px-4 py-3">
        <input
          value={inputStr}
          onChange={(e) => {
            setInputStr(e.target.value);
            const p = tryParse(e.target.value);
            if (p.ok && Array.isArray(p.value)) {
              setInputErr(false);
              onInput(p.value);
            } else {
              setInputErr(true);
            }
          }}
          className={
            "w-full rounded-md border bg-background px-4 py-3 font-mono text-sm outline-none transition-all duration-300 " +
            (inputErr ? "border-destructive" : "border-border focus:border-primary")
          }
          aria-invalid={inputErr}
          aria-label={`Input for ${test.description}`}
        />
      </td>
      <td className="px-4 py-3">
        <input
          value={expectedStr}
          onChange={(e) => {
            setExpectedStr(e.target.value);
            const p = tryParse(e.target.value);
            if (p.ok) {
              setExpectedErr(false);
              onExpected(p.value);
            } else {
              setExpectedErr(true);
            }
          }}
          className={
            "w-full rounded-md border bg-background px-4 py-3 font-mono text-sm outline-none transition-all duration-300 " +
            (expectedErr ? "border-destructive" : "border-border focus:border-primary")
          }
          aria-invalid={expectedErr}
          aria-label={`Expected output for ${test.description}`}
        />
      </td>
      <td className="px-2 py-3">
        <Button type="button"
          onClick={onRemove}
          className="rounded-md px-3 py-2 text-sm text-muted-foreground transition-all duration-300 hover:bg-destructive/10 hover:text-destructive"
        >
          ✕
        </Button>
      </td>
    </tr>
  );
}
