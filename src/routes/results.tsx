import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef } from "react";
import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/routes/refine";
import { useSpec2Code } from "@/lib/spec2code-store";
import { addRun, createProblemKey, type RunRecord } from "@/lib/run-history";

export const Route = createFileRoute("/results")({
  head: () => ({
    meta: [
      { title: "Test Results — Spec2Code" },
      {
        name: "description",
        content:
          "Review which test cases passed, compare expected and actual results, and refine your solution.",
      },
      { property: "og:title", content: "Test Results — Spec2Code" },
      { property: "og:description", content: "A detailed report of your solution’s test results." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: ResultsPage,
});

function fmt(v: unknown) {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function ResultsPage() {
  const navigate = useNavigate();
  const {
    results,
    suggestions,
    suggestionsLoading,
    reset,
    codeAttempts,
    llmCalls,
    currentRunId,
    problem,
    hasPredeterminedSignature,
    runModel,
    runLanguage,
  } = useSpec2Code();
  const savedRunIds = useRef(new Set<string>());

  const runRecord = useMemo<RunRecord | null>(() => {
    if (results.length === 0 || !currentRunId || codeAttempts <= 0) return null;
    const passed = results.filter((result) => result.passed).length;
    const promptTokens = llmCalls.reduce(
      (sum, call) => sum + (call.promptEvalCount ?? call.promptTokens ?? 0),
      0,
    );
    const generatedTokens = llmCalls.reduce(
      (sum, call) => sum + (call.evalCount ?? call.generatedTokens ?? 0),
      0,
    );
    const normalizedProblem = problem.trim().replace(/\s+/g, " ");
    return {
      id: currentRunId,
      timestamp: new Date().toISOString(),
      problemTitle: normalizedProblem.slice(0, 120),
      problemKey: createProblemKey(problem, hasPredeterminedSignature),
      model: runModel,
      language: runLanguage,
      passed,
      total: results.length,
      passRate: Math.round((passed / results.length) * 100),
      codeAttempts,
      totalLlmMs: llmCalls.reduce((sum, call) => sum + call.latencyMs, 0),
      promptTokens,
      generatedTokens,
    };
  }, [
    results,
    currentRunId,
    codeAttempts,
    llmCalls,
    problem,
    hasPredeterminedSignature,
    runModel,
    runLanguage,
  ]);

  useEffect(() => {
    if (!runRecord || suggestionsLoading || savedRunIds.current.has(runRecord.id)) return;
    savedRunIds.current.add(runRecord.id);
    addRun(runRecord);
  }, [runRecord, suggestionsLoading]);

  if (results.length === 0) {
    return (
      <AppShell>
        <EmptyState message="Run your code first to see results." to="/code" cta="Go to editor" />
      </AppShell>
    );
  }

  const passed = results.filter((r) => r.passed).length;
  const total = results.length;
  const percentage = Math.round((passed / total) * 100);
  const allPass = passed === total;
  const visibleSuggestions = suggestions.length > 0
    ? suggestions
    : ["Review the failing inputs and return the expected value for each case."];
  const ringCircumference = 2 * Math.PI * 42;
  const passedArcLength = (percentage / 100) * ringCircumference;
  const failedArcLength = ringCircumference - passedArcLength;

  return (
    <AppShell>
      {/* HEADER */}
      <div className="mb-8 flex flex-wrap items-center justify-between gap-4 rounded-md border border-border/50 bg-card p-6 shadow-xl">
        <div>
          <h1 className="text-3xl font-bold">Results</h1>

          <p className="mt-2 text-sm text-muted-foreground">
            {passed} of {total} tests passed.
          </p>
        </div>

        <div className="flex gap-2">
          <Button
            type="button"
            onClick={() => navigate({ to: "/code" })}
            variant="outline"
            className="px-6 py-3 text-sm font-medium"
          >
            ← Back to editor
          </Button>

          <Button
            type="button"
            onClick={() => {
              reset();
              navigate({ to: "/" });
            }}
            className="px-6 py-3 text-sm font-semibold shadow-lg hover:shadow-primary/20"
          >
            Start over
          </Button>
        </div>
      </div>

      {/* OVERALL STATUS */}
      <div
        className={
          `
          mb-8 
          rounded-md 
          border 
          p-5 
          shadow-xl 
          transition-all 
          duration-300 
          hover:shadow-2xl
          ` +
          (allPass ? " border-success/30 bg-success/10" : " border-destructive/30 bg-destructive/5")
        }
      >
        <div className="flex items-center gap-3">
          <div
            className={
              `
              grid 
              h-12 
              w-12 
              place-items-center 
              rounded-full 
              text-xl 
              font-bold
              ` + (allPass ? " bg-success/20 text-success" : " bg-destructive/20 text-destructive")
            }
          >
            {allPass ? "✓" : "!"}
          </div>

          <div>
            <div className="text-base font-semibold">
              {allPass
                ? "All tests passed"
                : `${total - passed} test${total - passed > 1 ? "s" : ""} failed`}
            </div>

            <div className="text-xs text-muted-foreground">
              {allPass ? "Ship it." : "Review the failures and suggestions below."}
            </div>
          </div>
        </div>
      </div>

      {/* MAIN DASHBOARD */}
      <div className="grid grid-cols-1 lg:grid-cols-10 gap-6 mt-6">
        {/* LEFT RESULTS */}
        <div className="lg:col-span-7 space-y-3">
          {results.map((r, i) => (
            <div
              key={i}
              className={
                `
                rounded-md 
                border 
                p-4 
                shadow-sm 
                transition-all 
                duration-300
                hover:-translate-y-0.5
                hover:shadow-lg
                ` + (r.passed ? " border-success/30 bg-card" : " border-destructive/40 bg-card")
              }
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <span
                    className={
                      `
                      rounded-full 
                      px-3 
                      py-1 
                      text-xs 
                      font-bold
                      ` +
                      (r.passed
                        ? " bg-success/10 text-success"
                        : " bg-destructive/10 text-destructive")
                    }
                  >
                    {r.passed ? "PASS" : "FAIL"}
                  </span>

                  <span className="text-sm font-semibold">{r.description}</span>
                </div>
              </div>

              <div className="mt-3 grid gap-2 text-xs md:grid-cols-3">
                <Field label="Input" value={fmt(r.input)} />

                <Field label="Expected" value={fmt(r.expectedOutput)} />

                <Field
                  label="Actual"
                  value={r.error ? "Error" : fmt(r.actual)}
                  tone={r.passed ? "muted" : "bad"}
                />
              </div>

              {r.time !== undefined && r.time !== null && (
                <div className="mt-2 text-right text-[10px] text-muted-foreground font-mono">
                  ⏱ {r.time}ms
                </div>
              )}

              {r.error && !r.passed && (
                <p
                  className="
                  mt-3 
                  rounded-lg 
                  border 
                  border-destructive/20 
                  bg-destructive/10 
                  p-3 
                  text-sm 
                  text-destructive
                "
                >
                  Error: {r.error}
                </p>
              )}
            </div>
          ))}

          {/* SUGGESTIONS */}
          {!allPass && (
            <div
              className="
                mt-6
                rounded-md
                border
                border-primary/30
                bg-primary/10
                p-4
                shadow-lg
                transition-all
                duration-300
                hover:shadow-primary/20
              "
            >
              <h2 className="text-sm font-semibold">💡 Suggestions for improvement</h2>
              {suggestionsLoading && (
                <p className="mt-3 text-sm text-muted-foreground">Generating better suggestions...</p>
              )}
              {visibleSuggestions.length > 0 && (
                <ul className="mt-3 space-y-2 text-sm">
                  {visibleSuggestions.map((s, i) => (
                    <li key={i} className="flex gap-2">
                      <span className="text-primary">•</span>
                      <span>{s}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        {/* RIGHT SIDE SUMMARY */}
        <div className="lg:col-span-3">
          <div
            className="
              sticky
              top-24
              rounded-md
              border
              border-border/60
              bg-card
              p-6
              shadow-lg
              transition-all
              duration-300
              hover:-translate-y-1
              hover:shadow-xl
              hover:shadow-primary/20
            "
          >
            <h2 className="mb-5 text-lg font-semibold">Test Summary</h2>

            <div className="mb-5 border-b border-border pb-4">
              <h3 className="mb-3 text-sm font-semibold">Performance</h3>
              <p className="mb-2 text-xs text-muted-foreground">
                {runModel} · {llmCalls.length} model call(s)
              </p>
              <div className="space-y-2 text-xs">
                {[
                  "requirementRefinement",
                  "testGeneration",
                  "testReflection",
                  "codeGeneration",
                  "suggestions",
                ].map((step) => {
                  const stepCalls = llmCalls.filter(
                    (call) => call.step === step || call.step.startsWith(`${step}:`),
                  );
                  if (stepCalls.length === 0) return null;
                  return (
                    <div key={step} className="flex justify-between gap-2">
                      <span className="text-muted-foreground">
                        {step.replace(/([A-Z])/g, " $1")}
                      </span>
                      <span>
                        {(stepCalls.reduce((sum, call) => sum + call.latencyMs, 0) / 1000).toFixed(
                          2,
                        )}
                        s ·{" "}
                        {stepCalls.reduce(
                          (sum, call) =>
                            sum +
                            (call.promptEvalCount ?? call.promptTokens ?? 0) +
                            (call.evalCount ?? call.generatedTokens ?? 0),
                          0,
                        )}{" "}
                        tokens
                      </span>
                    </div>
                  );
                })}
                <div className="flex justify-between border-t border-border pt-2 font-medium">
                  <span>Total</span>
                  <span>
                    {(llmCalls.reduce((sum, call) => sum + call.latencyMs, 0) / 1000).toFixed(2)}s ·{" "}
                    {llmCalls.reduce(
                      (sum, call) =>
                        sum +
                        (call.promptEvalCount ?? call.promptTokens ?? 0) +
                        (call.evalCount ?? call.generatedTokens ?? 0),
                      0,
                    )}{" "}
                    tokens
                  </span>
                </div>
              </div>
            </div>

            {/* SCORE CIRCLE */}

            <div className="flex justify-center mb-6">
              <div className="relative h-32 w-32">
                <svg viewBox="0 0 100 100" className="h-32 w-32 -rotate-90">
                  {percentage === 100 ? (
                    <circle
                      cx="50"
                      cy="50"
                      r="42"
                      fill="none"
                      className="stroke-success transition-all duration-500"
                      strokeWidth="10"
                    />
                  ) : percentage === 0 ? (
                    <circle
                      cx="50"
                      cy="50"
                      r="42"
                      fill="none"
                      className="stroke-destructive transition-all duration-500"
                      strokeWidth="10"
                    />
                  ) : (
                    <>
                      <circle
                        cx="50"
                        cy="50"
                        r="42"
                        fill="none"
                        className="stroke-destructive transition-all duration-500"
                        strokeWidth="10"
                        strokeLinecap="butt"
                        strokeDasharray={`${failedArcLength} ${ringCircumference}`}
                        strokeDashoffset={-passedArcLength}
                      />
                      <circle
                        cx="50"
                        cy="50"
                        r="42"
                        fill="none"
                        className="stroke-success transition-all duration-500"
                        strokeWidth="10"
                        strokeLinecap="butt"
                        strokeDasharray={`${passedArcLength} ${ringCircumference}`}
                      />
                    </>
                  )}
                </svg>
                <div
                  className={
                    "absolute inset-0 flex items-center justify-center rounded-full " +
                    (percentage >= 70 ? "bg-success/10" : "bg-destructive/10")
                  }
                  style={{ margin: "14px" }}
                >
                  <span
                    className={
                      "text-2xl font-bold " +
                      (percentage === 100
                        ? "text-success"
                        : percentage === 0
                          ? "text-destructive"
                          : "text-foreground")
                    }
                  >
                    {percentage}%
                  </span>
                </div>
              </div>
            </div>

            {/* STATS */}

            <div className="space-y-3 text-sm">
              <div className="flex justify-between">
                <span>Passed</span>

                <span className="font-bold text-success">{passed}</span>
              </div>

              <div className="flex justify-between">
                <span>Failed</span>

                <span className="font-bold text-destructive">{total - passed}</span>
              </div>

              <div className="flex justify-between">
                <span>Total</span>

                <span className="font-bold">{total}</span>
              </div>

              {codeAttempts > 0 && (
                <div className="flex justify-between border-t border-border/40 pt-3">
                  <span className="text-muted-foreground">Attempts</span>
                  <span className="font-bold text-primary">{codeAttempts}</span>
                </div>
              )}

              {runModel && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Model</span>
                  <span className="font-mono text-xs font-semibold text-primary">{runModel}</span>
                </div>
              )}

              {runLanguage && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Language</span>
                  <span className="font-mono text-xs font-semibold">
                    {runLanguage === "manual"
                      ? "Manual"
                      : runLanguage === "javascript"
                        ? "⚡ JS"
                        : "🐍 Python"}
                  </span>
                </div>
              )}
            </div>

            {/* PROGRESS BAR */}

            <div className="mt-6 h-3 overflow-hidden rounded-full bg-secondary">
              <div
                className={
                  `
                  h-full
                  transition-all
                  duration-500
                  ` + (percentage >= 70 ? " bg-success" : " bg-destructive")
                }
                style={{
                  width: `${percentage}%`,
                }}
              />
            </div>

            {/* STATUS */}

            <div className="mt-6 text-center">
              {allPass ? (
                <span
                  className="
                      rounded-full
                      bg-success/10
                      px-4
                      py-2
                      text-sm
                      text-success
                    "
                >
                  All Tests Passed 🎉
                </span>
              ) : (
                <span
                  className="
                      rounded-full
                      bg-destructive/10
                      px-4
                      py-2
                      text-sm
                      text-destructive
                    "
                >
                  Some Tests Failed
                </span>
              )}
            </div>
          </div>
        </div>
      </div>
    </AppShell>
  );
}

function Field({
  label,
  value,
  tone = "muted",
}: {
  label: string;
  value: string;
  tone?: "muted" | "bad";
}) {
  return (
    <div
      className="
        rounded-lg
        border
        border-border/50
        bg-secondary/20
        px-3
        py-2
        transition
        hover:bg-secondary/40
      "
    >
      <div
        className="
          text-[10px]
          font-medium
          uppercase
          tracking-wide
          text-primary
        "
      >
        {label}
      </div>

      <div
        className={
          `
          mt-1
          break-all
          font-mono
          text-xs
          ` + (tone === "bad" ? " text-destructive" : " text-foreground")
        }
      >
        {value}
      </div>
    </div>
  );
}
