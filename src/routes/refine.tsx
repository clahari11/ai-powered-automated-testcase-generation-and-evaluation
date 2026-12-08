import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { useSpec2Code, type Language } from "@/lib/spec2code-store";
import { generateTests, validateTestsConsistency } from "@/lib/spec2code.functions";

export const Route = createFileRoute("/refine")({
  head: () => ({
    meta: [
      { title: "Review Requirements — Spec2Code" },
      { name: "description", content: "Review the problem requirements and choose a language before drafting its test cases." },
      { property: "og:title", content: "Review Requirements — Spec2Code" },
      { property: "og:description", content: "Shape the function requirements and prepare test cases." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: RefinePage,
});

function RefinePage() {
  const navigate = useNavigate();
  const generateTestsFn = useServerFn(generateTests);
  const validateTestsFn = useServerFn(validateTestsConsistency);
  const {
    problem,
    title,
    requirements,
    signature,
    argNames,
    aiLanguage,
    setAiLanguage,
    setRequirements,
    setTests,
    appendLlmCalls,
    llmModel,
  } = useSpec2Code();

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!problem) {
    return (
      <AppShell>
        <EmptyState
          message="Start by entering a programming problem on the home page."
          to="/"
          cta="Go Home"
        />
      </AppShell>
    );
  }

  function updateReq(i: number, value: string) {
    const next = [...requirements];
    next[i] = value;
    setRequirements(next);
  }

  function removeReq(i: number) {
    setRequirements(requirements.filter((_, idx) => idx !== i));
  }

  function addReq() {
    setRequirements([...requirements, ""]);
  }

  async function next() {
    setLoading(true);
    setError(null);

    try {
      const res = await generateTestsFn({
        data: {
          problem,
          requirements: requirements.filter(Boolean),
          signature,
          argNames,
          language: aiLanguage,
          model: llmModel,
        },
      });

      const consistency = await validateTestsFn({
        data: {
          problem,
          requirements: requirements.filter(Boolean),
          signature,
          tests: res.tests,
        },
      });
      if (!consistency.valid) {
        throw new Error("Some generated tests do not match the approved function signature. Please try again.");
      }
      setTests(consistency.tests);
      appendLlmCalls(res.metrics.llmCalls);

      navigate({ to: "/tests" });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to generate tests");
    } finally {
      setLoading(false);
    }
  }

  return (
    <AppShell>
      <div className="mb-10 rounded-md border border-border/50 bg-card p-6 shadow-xl">
        <h2 className="text-2xl font-bold">Refined Requirements</h2>

        <p className="mt-2 text-sm text-muted-foreground">
          Review and edit the generated requirements before generating test cases.
        </p>

        <div className="mt-6 rounded-md bg-background/50 p-4">
          <h3 className="font-semibold">Programming Language</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Select the language for test generation and code execution.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            {(["javascript", "python"] as Language[]).map((lang) => (
              <Button type="button"
                key={lang}
                onClick={() => setAiLanguage(lang)}
                variant={aiLanguage === lang ? "secondary" : "outline"}
                className="px-5 py-2 text-sm font-semibold"
              >
                {lang === "javascript" ? "⚡ JavaScript" : "🐍 Python"}
              </Button>
            ))}
            <span className="ml-2 rounded-full border border-border/50 bg-secondary/50 px-3 py-1 font-mono text-xs text-muted-foreground">
              {signature}
            </span>
          </div>
        </div>
      </div>

      <div className="grid gap-8 lg:grid-cols-2">
        <Card title="Original Problem">
          <p className="whitespace-pre-wrap leading-7 text-muted-foreground">{problem}</p>
        </Card>

        <Card
          title={title || "Generated Requirements"}
          subtitle="You can modify or remove any requirement."
        >
          <ul className="space-y-4">
            {requirements.map((r, i) => (
              <li
                key={i}
                className="group flex items-start gap-3 rounded-md border border-border/50 bg-background/40 p-3 transition-all duration-300 hover:border-primary hover:shadow-lg hover:shadow-primary/10"
              >
                <span className="mt-3 h-2 w-2 rounded-full bg-primary" />

                <input
                  value={r}
                  onChange={(e) => updateReq(i, e.target.value)}
                  className="flex-1 rounded-md border border-border bg-background px-4 py-3 text-sm outline-none transition-all duration-300 focus:border-primary focus:ring-2 focus:ring-ring/30"
                />

                <Button type="button"
                  onClick={() => removeReq(i)}
                  className="rounded-lg px-3 py-2 text-sm text-muted-foreground transition-all duration-300 hover:bg-destructive/10 hover:text-destructive"
                >
                  ✕
                </Button>
              </li>
            ))}
          </ul>

          <Button type="button"
            onClick={addReq}
            variant="outline"
            className="mt-5 border-dashed border-primary/40 text-primary hover:bg-primary/10"
          >
            + Add Requirement
          </Button>
        </Card>
      </div>

      {error && <p className="mt-6 text-sm font-medium text-destructive">{error}</p>}

      <div className="mt-10 flex justify-end">
        <Button type="button"
          onClick={next}
          disabled={loading || requirements.length === 0}
          size="lg"
          className="text-sm font-semibold shadow-lg hover:shadow-primary/20"
        >
          {loading ? "✨ Generating Test Cases..." : "✨ Generate Test Cases →"}
        </Button>
      </div>
    </AppShell>
  );
}

function Card({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-md border border-border/50 bg-card p-6 shadow-xl transition-all duration-300 hover:-translate-y-1 hover:border-primary/30 hover:shadow-primary/20">
      <h2 className="text-xl font-bold">{title}</h2>

      {subtitle && <p className="mt-2 text-sm text-muted-foreground">{subtitle}</p>}

      <div className="mt-5">{children}</div>
    </div>
  );
}

export function EmptyState({ message, to, cta }: { message: string; to: string; cta: string }) {
  const navigate = useNavigate();

  return (
    <div className="mx-auto max-w-lg rounded-md border border-border/50 bg-card p-10 text-center shadow-xl">
      <h2 className="text-2xl font-bold">No Problem Found</h2>

      <p className="mt-4 text-muted-foreground">{message}</p>

      <Button type="button"
        onClick={() => navigate({ to })}
        size="lg"
        className="mt-8 font-semibold hover:shadow-primary/20"
      >
        {cta}
      </Button>
    </div>
  );
}
