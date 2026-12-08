import { ClientOnly, createFileRoute, useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useState } from "react";
import { useServerFn } from "@tanstack/react-start";

const Editor = lazy(() => import("@monaco-editor/react").then((m) => ({ default: m.default })));

import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/routes/refine";
import { useSpec2Code, getDefaultCode } from "@/lib/spec2code-store";
import { generateCode } from "@/lib/spec2code.functions";
import { generateSuggestions } from "@/lib/spec2code.functions";
import { runAllTests } from "@/lib/code-executor";
import { generateWithRetries, MAX_CODE_RETRIES } from "@/lib/code-generation";
import { buildLocalSuggestions, isCurrentRunId } from "@/lib/suggestions";

export const Route = createFileRoute("/code")({
  head: () => ({
    meta: [
      { title: "Code Editor — Spec2Code" },
      {
        name: "description",
        content: "Write or generate a solution and run each test safely in your browser.",
      },
      { property: "og:title", content: "Code Editor — Spec2Code" },
      { property: "og:description", content: "Build and run a solution against your test cases." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: CodePage,
});

function CodePage() {
  const navigate = useNavigate();
  const generateCodeFn = useServerFn(generateCode);
  const generateSuggestionsFn = useServerFn(generateSuggestions);
  const {
    problem,
    requirements,
    tests,
    generatedCode,
    manualCode,
    setGeneratedCode,
    setManualCode,
    setResults,
    setSuggestions,
    setSuggestionsLoading,
    setSuggestionsUnavailable,
    setCurrentRunId,
    appendLlmCalls,
    setCodeAttempts,
    setLlmModel,
    setGeneratedCodeModel,
    setCurrentRunMetadata,
    llmModel,
    generatedCodeModel,
    signature,
    argNames,
    aiLanguage,
    manualLanguage,
    setAiLanguage,
    setManualLanguage,
  } = useSpec2Code();
  const [generating, setGenerating] = useState(false);
  const [generationStatus, setGenerationStatus] = useState("Generating solution...");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [viewState, setViewState] = useState<"selection" | "generate" | "manual">("selection");

  const activeCode = viewState === "generate" ? generatedCode : manualCode;
  const setActiveCode = viewState === "generate" ? setGeneratedCode : setManualCode;
  const activeLanguage = viewState === "generate" ? aiLanguage : manualLanguage;
  const setActiveLanguage = viewState === "generate" ? setAiLanguage : setManualLanguage;

  if (!problem) {
    return (
      <AppShell>
        <EmptyState message="Start by entering a problem on the home page." to="/" cta="Go home" />
      </AppShell>
    );
  }

  async function generate() {
    setGenerating(true);
    setGenerationStatus("Generating solution...");
    setError(null);
    const requestedModel = llmModel;

    try {
      let attemptNumber = 0;
      const generated = await generateWithRetries(
        (feedback) => {
          attemptNumber++;
          if (attemptNumber > 1) {
            setGenerationStatus(`Attempt ${attemptNumber} of ${MAX_CODE_RETRIES} - fixing failing tests...`);
          }
          return generateCodeFn({
            data: {
              problem,
              requirements,
              tests,
              signature,
              argNames,
              language: aiLanguage,
              model: requestedModel,
              ...(feedback ?? {}),
            },
          });
        },
        runAllTests,
        tests,
      );
      if (!generated.best) throw new Error("Code generation returned no attempts.");

      setGeneratedCode(generated.best.code.trim());
      setCodeAttempts(generated.attempts.length);
      appendLlmCalls(generated.attempts.flatMap((attempt, index) =>
        attempt.llmCalls.map((call) => ({ ...call, step: `codeGeneration:attempt${index + 1}` })),
      ));
      setGeneratedCodeModel(generated.best.model || requestedModel);
      if (generated.best.model) setLlmModel(generated.best.model);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Generation failed");
    } finally {
      setGenerating(false);
      setGenerationStatus("Generating solution...");
    }
  }

  async function run() {
    setRunning(true);
    setError(null);
    const currentRunId = crypto.randomUUID();
    setCurrentRunId(currentRunId);
    try {
      // Run all tests directly — test validation happens at generation time, not here.
      const results = await runAllTests(activeCode, tests, activeLanguage);
      const runModel = viewState === "manual" ? "Manual" : (generatedCodeModel ?? "Manual");
      const runLanguage = viewState === "manual" ? "manual" : activeLanguage;
      const failedTests = results.filter((result) => !result.passed);
      setCurrentRunMetadata(runModel, runLanguage);
      if (viewState === "manual") setCodeAttempts(1);
      setResults(results);
      setSuggestions(failedTests.length ? buildLocalSuggestions(failedTests) : []);
      setSuggestionsUnavailable(false);
      if (failedTests.length > 0) {
        setSuggestionsLoading(true);
        void (async () => {
          let timeoutId = 0;
          try {
            const timeout = new Promise<never>((_, reject) => {
              timeoutId = window.setTimeout(() => reject(new Error("Suggestion request timed out.")), 25_000);
            });
            const request = generateSuggestionsFn({
              data: {
                problem,
                requirements,
                code: activeCode,
                language: activeLanguage,
                model: viewState === "generate" ? (generatedCodeModel ?? llmModel) : llmModel,
                currentRunId,
                failedTests: failedTests.slice(0, 5).map(
                  ({ description, input, expectedOutput, actual, error }) => ({
                    description,
                    input,
                    expectedOutput,
                    actual,
                    ...(error ? { error } : {}),
                  }),
                ),
              },
            });
            const response = await Promise.race([request, timeout]);
            if (response.currentRunId === currentRunId && isCurrentRunId(useSpec2Code.getState().currentRunId, currentRunId)) {
              if (response.suggestions.length > 0) setSuggestions(response.suggestions);
              appendLlmCalls(response.llmCalls);
            }
          } catch {
            if (isCurrentRunId(useSpec2Code.getState().currentRunId, currentRunId)) {
              setSuggestionsUnavailable(false);
            }
          } finally {
            window.clearTimeout(timeoutId);
            if (isCurrentRunId(useSpec2Code.getState().currentRunId, currentRunId)) {
              setSuggestionsLoading(false);
            }
          }
        })();
      } else {
        setSuggestionsLoading(false);
      }
      void navigate({ to: "/results" });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Run failed");
    } finally {
      setRunning(false);
    }
  }

  const handleGenerateClick = () => {
    setViewState("generate");
    if (!generatedCode) {
      setGeneratedCode(getDefaultCode(aiLanguage, signature));
    }
  };

  const handleManualClick = () => {
    setViewState("manual");
  };

  return (
    <AppShell>
      <style>{`
        @keyframes fadeSlideIn {
          from { opacity: 0; transform: translateY(16px); }
          to { opacity: 1; transform: translateY(0); }
        }
        .animate-fade-slide {
          animation: fadeSlideIn 0.5s cubic-bezier(0.16, 1, 0.3, 1) forwards;
        }
      `}</style>

      {viewState === "selection" && (
        <div className="flex min-h-[70vh] flex-col items-center justify-center animate-fade-slide">
          <h1 className="mb-4 text-4xl font-bold tracking-tight">Choose Your Path</h1>
          <p className="mb-12 max-w-lg text-center text-lg text-muted-foreground">
            How would you like to solve this problem? You can let AI generate a complete solution,
            or write it yourself from scratch.
          </p>

          <div className="grid w-full max-w-4xl grid-cols-1 gap-8 md:grid-cols-2">
            <Button
              type="button"
              onClick={handleGenerateClick}
              variant="outline"
              className="group relative h-full w-full min-w-0 flex-col items-center justify-center whitespace-normal border-primary/30 bg-primary/5 p-8 text-balance text-center hover:-translate-y-1 hover:bg-primary/10 hover:shadow-xl hover:shadow-primary/20 sm:p-12"
            >
              <div className="mb-6 flex h-24 w-24 shrink-0 items-center justify-center rounded-full bg-primary/20 transition-transform duration-500 group-hover:scale-110">
                <span className="text-5xl">✨</span>
              </div>
              <h3 className="mb-4 text-2xl font-bold text-primary">Generate Code</h3>
              <p className="min-w-0 w-full whitespace-normal text-sm leading-relaxed text-muted-foreground">
                Let AI generate a complete solution based on the approved requirements and test
                cases.
              </p>
            </Button>

            <Button
              type="button"
              onClick={handleManualClick}
              variant="outline"
              className="group relative h-full w-full min-w-0 flex-col items-center justify-center whitespace-normal border-border bg-card p-8 text-balance text-center hover:-translate-y-1 hover:bg-secondary hover:shadow-xl sm:p-12"
            >
              <div className="mb-6 flex h-24 w-24 shrink-0 items-center justify-center rounded-full bg-primary/20 transition-transform duration-500 group-hover:scale-110">
                <span className="text-5xl">💻</span>
              </div>
              <h3 className="mb-4 text-2xl font-bold text-primary">Write Code Yourself</h3>
              <p className="min-w-0 w-full whitespace-normal text-sm leading-relaxed text-muted-foreground">
                Open the editor and solve the problem manually.
              </p>
            </Button>
          </div>
        </div>
      )}

      {viewState !== "selection" && (
        <div className="space-y-6 animate-fade-slide">
          {/* Header */}
          <div className="rounded-md border border-border/50 bg-card p-6 shadow-xl">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="text-3xl font-bold">
                  {viewState === "generate" ? "AI Generated Solution" : "Write Your Own Solution"}
                </h1>
                <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
                  {viewState === "generate"
                    ? "Review and modify the AI-generated solution below before running tests. The function "
                    : "Write your solution below. The function "}
                  <code className="mx-1 rounded bg-secondary px-2 py-1 font-mono">solve()</code>
                  will run against each test case in an isolated browser worker.
                </p>
              </div>

              <Button
                type="button"
                onClick={() => setViewState("selection")}
                variant="outline"
                className="text-sm font-medium"
              >
                Back to Selection
              </Button>
            </div>
          </div>

          {/* Editor Container */}
          <div className="flex flex-col overflow-hidden rounded-md border border-border/50 bg-card shadow-2xl">
            {/* Editor Header */}
            <div className="flex items-center justify-between border-b border-border bg-secondary/30 px-5 py-3">
              <div>
                <h2 className="font-semibold">
                  {activeLanguage === "javascript" ? "JavaScript" : "Python"} Editor
                </h2>
                <p className="mt-1 text-xs text-muted-foreground">
                  {generating ? generationStatus : "Ready to edit."}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <label className="text-xs font-medium text-muted-foreground">Language:</label>
                <select
                  value={activeLanguage}
                  onChange={(e) => setActiveLanguage(e.target.value as "javascript" | "python")}
                  className="rounded-md border border-border bg-card px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  disabled={generating || running}
                >
                  <option value="javascript">JavaScript</option>
                  <option value="python">Python</option>
                </select>
              </div>
            </div>

            {/* Monaco Editor */}
            <ClientOnly
              fallback={
                <div className="grid h-[55vh] place-items-center text-sm text-muted-foreground">
                  Loading Editor...
                </div>
              }
            >
              <Suspense
                fallback={
                  <div className="grid h-[55vh] place-items-center text-sm text-muted-foreground">
                    Loading Editor...
                  </div>
                }
              >
                <Editor
                  height="55vh"
                  language={activeLanguage}
                  theme="vs-dark"
                  value={activeCode}
                  onChange={(v) => setActiveCode(v ?? "")}
                  options={{
                    minimap: { enabled: false },
                    fontSize: 15,
                    tabSize: 2,
                    scrollBeyondLastLine: false,
                    padding: { top: 18 },
                    smoothScrolling: true,
                    cursorBlinking: "smooth",
                    roundedSelection: true,
                    fontFamily: "JetBrains Mono, Consolas, monospace",
                  }}
                />
              </Suspense>
            </ClientOnly>

            {/* Editor Footer Actions */}
            <div className="flex items-center justify-between border-t border-border bg-secondary/20 p-4">
              <div className="flex gap-3">
                {viewState === "generate" && (
                  <Button
                    type="button"
                    onClick={generate}
                    disabled={generating}
                    variant="outline"
                    className="border-primary/30 bg-primary/10 px-6 py-3 text-sm font-semibold text-primary hover:bg-primary/20"
                  >
                    {generating ? "Generating..." : "✨ Generate AI Solution"}
                  </Button>
                )}
              </div>

              <Button
                type="button"
                onClick={run}
                disabled={running || tests.length === 0}
                size="lg"
                className="px-8 text-sm font-semibold shadow-lg hover:shadow-primary/20"
              >
                {running ? "Running..." : `▶ Run ${tests.length} Tests`}
              </Button>
            </div>
          </div>

          {error && (
            <div className="mt-6 rounded-md border border-destructive/20 bg-destructive/10 p-4 animate-fade-slide">
              <p className="text-sm text-destructive">{error}</p>
            </div>
          )}
        </div>
      )}
    </AppShell>
  );
}
