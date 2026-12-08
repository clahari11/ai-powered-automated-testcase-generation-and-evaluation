type RequestData = { code: string; input: unknown[] };

function disableNetworkAccess() {
  const deny = () => {
    throw new Error("Network access is disabled while running code.");
  };
  Object.defineProperty(self, "fetch", { value: deny, configurable: false, writable: false });
  for (const name of ["XMLHttpRequest", "WebSocket", "EventSource", "WebTransport", "Worker", "SharedWorker", "BroadcastChannel", "importScripts"]) {
    Object.defineProperty(self, name, { value: undefined, configurable: false, writable: false });
  }
}

self.onmessage = async (event: MessageEvent<RequestData>) => {
  try {
    disableNetworkAccess();
    const { code, input } = event.data;
    const source = `${code}\n; if (typeof solve !== "function") throw new Error('No function named "solve" was defined.');\n return solve(...__inputs);`;
    const run = new Function("__inputs", source) as (args: unknown[]) => unknown;
    const actual = await run(input);
    if (actual === undefined) return self.postMessage({ actual: null });
    return self.postMessage({ actual: JSON.parse(JSON.stringify(actual)) });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    self.postMessage({ error: message });
  }
};