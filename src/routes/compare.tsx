import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { AppShell } from "@/components/app-shell";
import {
  clearRuns,
  COMPARISON_MODELS,
  getComparableModelRuns,
  getRunPassRate,
  groupRunsByProblem,
  getRuns,
  getRunProblemKey,
  type RunRecord,
} from "@/lib/run-history";

function modelLabel(model: string): string {
  if (model === "mistral:latest") return "Mistral";
  if (model === "qwen2.5-coder:latest") return "Qwen 2.5 Coder";
  return model;
}

export const Route = createFileRoute("/compare")({
  head: () => ({
    meta: [
      { title: "Compare Models — Spec2Code" },
      {
        name: "description",
        content: "Compare saved Mistral and Qwen runs for the same programming problems.",
      },
      { property: "og:title", content: "Compare Models — Spec2Code" },
      {
        property: "og:description",
        content: "Compare pass rates, attempts, timing, and token counts.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: ComparePage,
});

function ComparePage() {
  const [runs, setRuns] = useState<RunRecord[]>([]);
  useEffect(() => {
    const refresh = () => setRuns(getRuns());
    refresh();
    window.addEventListener("storage", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("storage", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);

  const grouped = useMemo(() => {
    return [...groupRunsByProblem(runs)];
  }, [runs]);

  const comparableRuns = useMemo(() => getComparableModelRuns(runs), [runs]);

  const modelSummaries = COMPARISON_MODELS.map((model) => {
    const modelRuns = comparableRuns.filter((run) => run.model === model);
    const average = (select: (run: RunRecord) => number) =>
      modelRuns.length
        ? modelRuns.reduce((sum, run) => sum + select(run), 0) / modelRuns.length
        : 0;
    return {
      model,
      count: modelRuns.length,
      passRate: average((run) => getRunPassRate(run)),
      attempts: average((run) => run.codeAttempts),
      time: average((run) => run.totalLlmMs),
    };
  });

  const comparativeText = useMemo(() => {
    const [mistral, qwen] = modelSummaries;
    if (!mistral || !qwen || mistral.count === 0 || qwen.count === 0) return "";
    const faster =
      mistral.time === qwen.time
        ? "Both models have the same average time"
        : mistral.time < qwen.time
          ? "Mistral was faster"
          : "Qwen was faster";
    const higherRate =
      mistral.passRate === qwen.passRate
        ? "Both models had the same average pass rate"
        : mistral.passRate > qwen.passRate
          ? "Mistral had the higher average pass rate"
          : "Qwen had the higher average pass rate";
    return `${faster}; ${higherRate}.`;
  }, [modelSummaries]);

  function exportCsv() {
    const headers = [
      "timestamp",
      "problemTitle",
      "problemKey",
      "model",
      "language",
      "passed",
      "total",
      "passRate",
      "codeAttempts",
      "totalLlmMs",
      "promptTokens",
      "generatedTokens",
    ];
    const escape = (value: string | number | undefined) =>
      `"${String(value ?? "").replaceAll('"', '""')}"`;
    const rows = runs.map((run) =>
      [
        run.timestamp,
        run.problemTitle,
        getRunProblemKey(run),
        run.model,
        run.language,
        run.passed,
        run.total,
        getRunPassRate(run),
        run.codeAttempts,
        run.totalLlmMs,
        run.promptTokens,
        run.generatedTokens,
      ]
        .map(escape)
        .join(","),
    );
    const csv = [headers.join(","), ...rows].join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "spec2code-comparison.csv";
    link.click();
    URL.revokeObjectURL(url);
  }

  const clearHistory = () => {
    clearRuns();
    setRuns([]);
  };

  return (
    <AppShell>
      <section className="space-y-7">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-5">
          <div>
            <p className="mb-2 text-xs font-semibold uppercase text-primary">Model evaluation</p>
            <h1 className="text-3xl font-semibold">Compare runs</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              Your run history is saved in this browser.
            </p>
          </div>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={exportCsv}
              disabled={runs.length === 0}
            >
              Export CSV
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={clearHistory}
              disabled={runs.length === 0}
            >
              Clear history
            </Button>
          </div>
        </div>

        {runs.length === 0 ? (
          <div className="border-y border-border py-14 text-center">
            <h2 className="text-lg font-semibold">
              Run the same problem on both models to see a comparison.
            </h2>
          </div>
        ) : (
          <>
            {comparativeText && (
              <p className="border-l-2 border-primary pl-4 text-sm text-foreground">
                {comparativeText}
              </p>
            )}

            <section aria-labelledby="problem-comparison-heading">
              <h2 id="problem-comparison-heading" className="mb-4 text-lg font-semibold">
                Results by problem
              </h2>
              {grouped.map(([problemKey, problemRuns]) => {
                const orderedRuns = [...problemRuns].sort(
                  (left, right) => Date.parse(right.timestamp) - Date.parse(left.timestamp),
                );
                const modelNames = [
                  ...COMPARISON_MODELS,
                  ...(orderedRuns.some((run) => run.model === "Manual") ? ["Manual"] : []),
                  ...orderedRuns
                    .map((run) => run.model)
                    .filter(
                      (model) =>
                        !COMPARISON_MODELS.includes(model as (typeof COMPARISON_MODELS)[number]) &&
                        model !== "Manual",
                    )
                    .filter((model, index, models) => models.indexOf(model) === index),
                ];
                const latestByModel = new Map<string, RunRecord>();
                for (const run of orderedRuns) {
                  if (!latestByModel.has(run.model)) latestByModel.set(run.model, run);
                }
                const latestRuns = new Set(latestByModel.values());
                const earlierRuns = orderedRuns.filter((run) => !latestRuns.has(run));
                const problemTitle = problemRuns[0]?.problemTitle || "Untitled problem";

                return (
                  <div key={problemKey} className="mb-6 border-t border-border pt-4">
                    <h3 className="mb-3 font-medium">{problemTitle}</h3>
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[760px] text-left text-sm">
                        <thead className="border-b border-border text-xs text-muted-foreground">
                          <tr>
                            <th className="py-2 pr-4">Model</th>
                            <th className="py-2 pr-4">Tests passed</th>
                            <th className="py-2 pr-4">Pass %</th>
                            <th className="py-2 pr-4">Attempts</th>
                            <th className="py-2 pr-4">Time</th>
                            <th className="py-2">Tokens generated</th>
                          </tr>
                        </thead>
                        <tbody>
                          {modelNames.map((model) => {
                            const run = latestByModel.get(model);
                            return run ? (
                              <tr key={run.id} className="border-b border-border/60">
                                <td className="py-3 pr-4">{modelLabel(run.model)}</td>
                                <td className="py-3 pr-4">
                                  {run.passed}/{run.total}
                                </td>
                                <td className="py-3 pr-4">{getRunPassRate(run)}%</td>
                                <td className="py-3 pr-4">{run.codeAttempts}</td>
                                <td className="py-3 pr-4">{(run.totalLlmMs / 1000).toFixed(2)}s</td>
                                <td className="py-3">{run.generatedTokens}</td>
                              </tr>
                            ) : COMPARISON_MODELS.includes(
                                model as (typeof COMPARISON_MODELS)[number],
                              ) ? (
                              <tr
                                key={model}
                                className="border-b border-border/60 text-muted-foreground"
                              >
                                <td className="py-3 pr-4">{modelLabel(model)}</td>
                                <td className="py-3" colSpan={5}>
                                  No run yet
                                </td>
                              </tr>
                            ) : null;
                          })}
                        </tbody>
                      </table>
                    </div>
                    {earlierRuns.length > 0 && (
                      <details className="mt-3 text-sm">
                        <summary className="cursor-pointer text-muted-foreground">
                          Earlier runs ({earlierRuns.length})
                        </summary>
                        <div className="mt-2 overflow-x-auto">
                          <table className="w-full min-w-[760px] text-left">
                            <thead className="border-b border-border text-xs text-muted-foreground">
                              <tr>
                                <th className="py-2 pr-4">Model</th>
                                <th className="py-2 pr-4">Tests passed</th>
                                <th className="py-2 pr-4">Pass %</th>
                                <th className="py-2 pr-4">Attempts</th>
                                <th className="py-2 pr-4">Time</th>
                                <th className="py-2">Tokens generated</th>
                              </tr>
                            </thead>
                            <tbody>
                              {earlierRuns.map((run) => (
                                <tr key={run.id} className="border-b border-border/60">
                                  <td className="py-3 pr-4">{modelLabel(run.model)}</td>
                                  <td className="py-3 pr-4">
                                    {run.passed}/{run.total}
                                  </td>
                                  <td className="py-3 pr-4">{getRunPassRate(run)}%</td>
                                  <td className="py-3 pr-4">{run.codeAttempts}</td>
                                  <td className="py-3 pr-4">
                                    {(run.totalLlmMs / 1000).toFixed(2)}s
                                  </td>
                                  <td className="py-3">{run.generatedTokens}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </details>
                    )}
                  </div>
                );
              })}
            </section>

            <section aria-labelledby="model-summary-heading">
              <h2 id="model-summary-heading" className="mb-4 text-lg font-semibold">
                Summary by model
              </h2>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-left text-sm">
                  <thead className="border-b border-border text-xs text-muted-foreground">
                    <tr>
                      <th className="py-2 pr-4">Model</th>
                      <th className="py-2 pr-4">Runs</th>
                      <th className="py-2 pr-4">Avg. pass rate</th>
                      <th className="py-2 pr-4">Avg. attempts</th>
                      <th className="py-2">Avg. time</th>
                    </tr>
                  </thead>
                  <tbody>
                    {modelSummaries.map((summary) => (
                      <tr key={summary.model} className="border-b border-border/60">
                        <td className="py-3 pr-4">{modelLabel(summary.model)}</td>
                        <td className="py-3 pr-4">{summary.count}</td>
                        <td className="py-3 pr-4">{summary.passRate.toFixed(1)}%</td>
                        <td className="py-3 pr-4">{summary.attempts.toFixed(1)}</td>
                        <td className="py-3">{(summary.time / 1000).toFixed(2)}s</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}
      </section>
    </AppShell>
  );
}
