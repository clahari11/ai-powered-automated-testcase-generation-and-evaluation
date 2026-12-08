import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

export const SUPPORTED_MODELS = [
  { value: "mistral:latest", label: "Mistral" },
  { value: "qwen2.5-coder:latest", label: "Qwen 2.5 Coder" },
] as const;

type SupportedModel = (typeof SUPPORTED_MODELS)[number]["value"];

export const DEFAULT_MODEL: SupportedModel = "mistral:latest";

export function normalizeModel(model: string | undefined | null): SupportedModel | null {
  if (!model) return null;
  const value = model.trim().toLowerCase();
  if (value === "mistral" || value === "mistral:latest") return "mistral:latest";
  if (["qwen", "qwen2.5-coder", "qwen2.5coder", "qwen2.5-coder:latest"].includes(value)) {
    return "qwen2.5-coder:latest";
  }
  return null;
}

export const MODEL_UNAVAILABLE_MESSAGE =
  "The selected model is unavailable. Check that your Ollama service is running and the model is installed.";

export type LlmMetadata = {
  model: string;
  latencyMs: number;
  promptEvalCount?: number;
  evalCount?: number;
  totalDuration?: number;
};
export type LlmCallRecord = LlmMetadata & { step: string };

const requestSchema = z.object({
  messages: z
    .array(z.object({ role: z.enum(["system", "user"]), content: z.string().max(30000) }))
    .min(1)
    .max(12),
  json: z.boolean().optional(),
  temperature: z.number().min(0).max(1).optional(),
  numPredict: z.number().int().positive().max(4096).optional(),
  keepAlive: z.string().max(20).optional(),
  model: z.enum(["mistral:latest", "qwen2.5-coder:latest"]).optional(),
});

export const callOllama = createServerFn({ method: "POST" })
  .validator((input) => requestSchema.parse(input))
  .handler(async ({ data }) => {
    const model = data.model ?? DEFAULT_MODEL;
    const rawUrl = process.env["OLLAMA_URL"]?.trim() ||
      (process.env["NODE_ENV"] !== "production" ? "http://localhost:11434" : undefined);
    if (!rawUrl) {
      throw new Error("AI is not configured. Add an Ollama endpoint to the secure project settings.");
    }

    const normalizedUrl = rawUrl.replace(/\/+$/, "");
    const url = normalizedUrl.endsWith("/api/chat") ? normalizedUrl : `${normalizedUrl}/api/chat`;

    try {
      const endpoint = new URL(url);
      const hostname = endpoint.hostname.toLowerCase();
      const isLocalDevEndpoint =
        hostname === "localhost" ||
        hostname === "127.0.0.1" ||
        hostname === "::1" ||
        hostname.endsWith(".local");

      const isAllowedLocalEndpoint =
        process.env["NODE_ENV"] !== "production" &&
        (endpoint.protocol === "http:" || endpoint.protocol === "https:") &&
        isLocalDevEndpoint;

      if (!isAllowedLocalEndpoint && endpoint.protocol !== "https:") {
        throw new Error("Use a reachable HTTPS endpoint for the Ollama service.");
      }

      if (!isAllowedLocalEndpoint && isLocalDevEndpoint) {
        throw new Error("Use a reachable HTTPS endpoint for the Ollama service.");
      }
    } catch (error) {
      if (error instanceof Error && error.message === "Use a reachable HTTPS endpoint for the Ollama service.") {
        throw error;
      }
      throw new Error("The Ollama endpoint must be a valid URL.");
    }

    const started = Date.now();
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages: data.messages,
          stream: false,
          ...(data.json ? { format: "json" } : {}),
          ...(data.temperature === undefined && data.numPredict === undefined
            ? {}
            : {
                options: {
                  ...(data.temperature === undefined ? {} : { temperature: data.temperature }),
                  ...(data.numPredict === undefined ? {} : { num_predict: data.numPredict }),
                },
              }),
          keep_alive: data.keepAlive ?? "10m",
        }),
        signal: AbortSignal.timeout(120000),
      });
    } catch {
      throw new Error("Could not reach the configured Ollama service. Check its endpoint and availability.");
    }

    if (!response.ok) {
      const status = response.status;
      const body = await response.text().catch(() => "");
      if (status === 404 || /model.*not found|pull the model/i.test(body)) {
        throw new Error(`${MODEL_UNAVAILABLE_MESSAGE} (model: ${model})`);
      }
      throw new Error(`Ollama returned an error (${status}). Check the service and selected model.`);
    }

    const payload: unknown = await response.json();
    if (!payload || typeof payload !== "object") {
      throw new Error("The Ollama service returned an invalid response.");
    }
    const message = (payload as { message?: { content?: unknown } }).message;
    const stats = payload as { prompt_eval_count?: unknown; eval_count?: unknown; total_duration?: unknown };
    const raw = typeof message?.content === "string" ? message.content : "";
    if (!raw) throw new Error("The selected model returned an empty response.");

    return {
      content: raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim(),
      meta: {
        model,
        latencyMs: Date.now() - started,
        ...(typeof stats.prompt_eval_count === "number" ? { promptEvalCount: stats.prompt_eval_count } : {}),
        ...(typeof stats.eval_count === "number" ? { evalCount: stats.eval_count } : {}),
        ...(typeof stats.total_duration === "number" ? { totalDuration: stats.total_duration } : {}),
      },
    };
  });

export async function callAIWithMeta(
  systemPrompt: string,
  userPrompt: string,
  wantJson = false,
  options: {
    model?: string;
    temperature?: number;
    numPredict?: number;
    keepAlive?: string;
  } = {},
): Promise<{ content: string; meta: LlmMetadata }> {
  const model = normalizeModel(options.model);
  if (!model) throw new Error(`${MODEL_UNAVAILABLE_MESSAGE} (unsupported model: ${options.model ?? ""})`);

  const request: {
    model: SupportedModel;
    json: boolean;
    messages: { role: "system" | "user"; content: string }[];
    temperature?: number;
    numPredict?: number;
    keepAlive?: string;
  } = {
    model,
    json: wantJson,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
  };
  if (options.temperature !== undefined) request.temperature = options.temperature;
  if (options.numPredict !== undefined) request.numPredict = options.numPredict;
  if (options.keepAlive !== undefined) request.keepAlive = options.keepAlive;

  return callOllama({
    data: request,
  });
}

export async function callAI(
  systemPrompt: string,
  userPrompt: string,
  wantJson = false,
  options: { model?: string; temperature?: number; numPredict?: number; keepAlive?: string } = {},
): Promise<string> {
  const result = await callAIWithMeta(systemPrompt, userPrompt, wantJson, options);
  return result.content;
}

export function getCurrentModel(): SupportedModel {
  return DEFAULT_MODEL;
}

export function getSupportedModels(): SupportedModel[] {
  return SUPPORTED_MODELS.map((model) => model.value);
}