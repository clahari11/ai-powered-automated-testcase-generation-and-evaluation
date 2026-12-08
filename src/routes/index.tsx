import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState, useEffect } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Button } from "@/components/ui/button";
import { AppShell } from "@/components/app-shell";
import {
  useSpec2Code,
  SUPPORTED_MODELS,
  loadStoredModel,
  loadStoredLanguage,
} from "@/lib/spec2code-store";
import { refineProblem } from "@/lib/spec2code.functions";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Spec2Code — AI-Powered Test Case Generation" },
      {
        name: "description",
        content:
          "AI-powered assistant that refines programming requirements, generates test cases, and produces optimized code.",
      },
      { property: "og:title", content: "Spec2Code — AI Programming Problem Workshop" },
      { property: "og:description", content: "Refine a programming problem, edit its tests, write code, and review each result." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Home,
});

const EXAMPLES = [
  "Add two numbers",
  "Check if a number is prime",
  "Find the nth Fibonacci number",
  "Check if a string is a palindrome",
  "Find the sum of an array",
  "Sort an array using bubble sort",
];

function Home() {
  const navigate = useNavigate();
  const refineProblemFn = useServerFn(refineProblem);
  const {
    problem,
    setProblem,
    setRefined,
    appendLlmCalls,
    reset,
    aiLanguage,
    setAiLanguage,
    llmModel,
    setLlmModel,
  } = useSpec2Code();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [modelLoading, setModelLoading] = useState(false);

  // Restore the previously selected model / language (persisted across sessions)
  useEffect(() => {
    const storedModel = loadStoredModel();
    const storedLang = loadStoredLanguage();
    setLlmModel(storedModel);
    setAiLanguage(storedLang);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleModelChange(model: string) {
    setModelLoading(true);
    // Selection is applied immediately and persisted — no silent fallback.
    setLlmModel(model);
    setModelLoading(false);
  }

  async function submit() {
    if (!problem.trim()) return;

    setLoading(true);
    setError(null);

    try {
      reset();
      setProblem(problem);

      const res = await refineProblemFn({
        data: { problem, language: aiLanguage, model: llmModel },
      });

      setRefined(res.title, res.requirements, res.signature, res.argNames);
      appendLlmCalls(res.metrics.llmCalls);

      navigate({ to: "/refine" });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setLoading(false);
    }
  }

  return (
    <AppShell>
      <section className="mx-auto max-w-5xl pt-5 sm:pt-10">
        <div className="mb-5 flex items-center gap-2 text-xs font-semibold uppercase text-primary">
          <span className="size-2 rounded-full bg-primary" /> Step 01 <span className="text-muted-foreground">/ 05</span>
        </div>
        <h1 className="max-w-3xl text-balance text-3xl font-semibold leading-tight sm:text-5xl">
          Start with a problem.
          <span className="block text-primary">Finish with a tested solution.</span>
        </h1>

        <p className="mt-5 max-w-2xl text-base leading-7 text-muted-foreground">
          Describe the programming task. Shape its requirements, review test cases, then write or generate a solution.
        </p>

        <div className="mt-8 border-y border-border bg-card/50 p-4 text-left sm:p-6">
          <textarea
            value={problem}
            onChange={(e) => setProblem(e.target.value)}
            placeholder="e.g. Add two numbers, check if a number is prime, sort an array..."
            className="min-h-[190px] w-full resize-y bg-transparent p-3 text-base leading-7 outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) submit();
            }}
          />

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
            <div className="flex items-center gap-3">
              <span className="text-xs text-muted-foreground">{problem.length} chars</span>

              {/* Model Selector */}
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-muted-foreground">Model:</span>
                <div className="flex gap-1">
                  {SUPPORTED_MODELS.map((m) => (
                    <Button
                      type="button"
                      key={m.value}
                      onClick={() => handleModelChange(m.value)}
                      disabled={modelLoading}
                      variant={llmModel === m.value ? "secondary" : "outline"}
                      size="sm"
                    >
                      {m.label}
                    </Button>
                  ))}
                </div>
              </div>
            </div>

            <Button
              type="button"
              onClick={submit}
              disabled={loading || !problem.trim()}
              size="lg"
            >
              {loading ? "Refining…" : "Refine problem →"}
            </Button>
          </div>
        </div>

        {error && <p className="mt-5 text-sm font-medium text-destructive">{error}</p>}

        <div className="mt-12 text-left">
          <h3 className="mb-4 text-sm font-semibold text-foreground">
            Try an example
          </h3>

          <div className="flex flex-wrap gap-3">
            {EXAMPLES.map((ex) => (
              <Button
                type="button"
                key={ex}
                onClick={() => setProblem(ex)}
                variant="outline"
                size="sm"
              >
                {ex}
              </Button>
            ))}
          </div>
        </div>
      </section>
    </AppShell>
  );
}
