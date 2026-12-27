/**
 * Frame classification rules for TachyonPulse profiles.
 *
 * Classifies every frame into one of six semantic categories so the flamegraph,
 * top functions table, and compare view can encode meaning with colour and
 * support "Focus on my code" (collapsing framework/stdlib noise).
 *
 * Order of precedence:
 *   1. Root synthetic node (`all`) -> "root"
 *   2. Thread root (`tid:NNN`) -> "thread"
 *   3. Async task marker (`<task>:Task-N:0`) -> "async"
 *   4. Third-party framework/server frames (uvicorn, starlette, fastapi, h11,
 *      pydantic, anyio, etc.) -> "framework"
 *   5. Python stdlib & asyncio internals -> "stdlib"
 *   6. Application code (target_app / user modules) -> "app"
 */

export type FrameCategory =
  | "root"
  | "thread"
  | "async"
  | "app"
  | "stdlib"
  | "framework";

export interface ClassifiableFrame {
  raw: string;
  name: string;
  file: string | null;
  kind: "root" | "thread" | "async" | "sync";
}

/** Files belonging exclusively to Python stdlib or asyncio runtime. */
const STDLIB_FILES = new Set([
  "<frozen runpy>",
  "runners.py",
  "base_events.py",
  "events.py",
  "windows_events.py",
  "proactor_events.py",
  "selector_events.py",
  "tasks.py",
  "queues.py",
  "futures.py",
  "coroutines.py",
  "socket.py",
  "copy.py",
  "_weakrefset.py",
  "__init__.py",
  "__init__",
  "threading.py",
  "selectors.py",
  "ssl.py",
  "json",
  "encoder.py",
  "decoder.py",
]);

/** Files belonging to ASGI/HTTP/web frameworks (uvicorn, starlette, fastapi, h11, pydantic, anyio). */
const FRAMEWORK_FILES = new Set([
  "server.py",
  "h11_impl.py",
  "httptools_impl.py",
  "proxy_headers.py",
  "applications.py",
  "errors.py",
  "_asgi.py",
  "_body_limit.py",
  "exceptions.py",
  "_exception_handler.py",
  "asyncexitstack.py",
  "routing.py",
  "responses.py",
  "datastructures.py",
  "requests.py",
  "middleware.py",
  "on.py",
  "_runtime.py",
  "_connection.py",
  "_events.py",
  "_headers.py",
  "_api.py",
  "logging.py",
  "type_adapter.py",
  "v2.py",
  "run.py",
  "config.py",
  "workers.py",
  "protocols.py",
  "websockets_impl.py",
  "concurrency.py",
  "_backends",
  "to_thread.py",
]);

/** Basename helper that handles both POSIX `/` and Windows `\` separators. */
function basename(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

/**
 * Known uvicorn/starlette/fastapi/stdlib entrypoints that share filenames
 * with user code (e.g. uvicorn/main.py:run).
 */
const FRAMEWORK_QUALIFIED_PREFIXES = [
  "main.py:run",
  "main.py:Server.",
  "main.py:main",
  "logging.py:AccessFormatter.",
  "logging.py:DefaultFormatter.",
  "logging.py:ColourizedFormatter.",
];

/** Path fragments that unambiguously identify installed packages / stdlib. */
const FRAMEWORK_PATH_MARKERS = [
  "/site-packages/uvicorn/",
  "/site-packages/starlette/",
  "/site-packages/fastapi/",
  "/site-packages/anyio/",
  "/site-packages/h11/",
  "/site-packages/pydantic/",
  "/site-packages/pydantic_core/",
  "/site-packages/sniffio/",
  "/site-packages/click/",
];

const STDLIB_PATH_MARKERS = [
  "/lib/asyncio/",
  "/lib/logging/",
  "/lib/runpy.py",
  "/lib/threading.py",
  "/lib/socket.py",
  "/lib/selectors.py",
];

/**
 * Known user/target_app entrypoints when only basename is available.
 * Frames from `target_app` or non-framework files default to `"app"`.
 */
const TARGET_APP_PATH_MARKERS = ["/target_app/", "\\target_app\\"];

/**
 * Classify a single frame into a semantic category.
 *
 * This function is intentionally pure and deterministic so every view
 * (Flamegraph, Top Functions, Compare) shares identical classification.
 */
export function classifyFrame(frame: ClassifiableFrame): FrameCategory {
  if (frame.kind === "root") {
    return "root";
  }
  if (frame.kind === "thread") {
    return "thread";
  }
  if (frame.kind === "async") {
    return "async";
  }

  const rawFile = frame.file ?? "";
  const lowerFile = rawFile.replace(/\\/g, "/").toLowerCase();
  const base = rawFile ? basename(rawFile) : "";
  const funcName = frame.name;

  // Explicit path markers win when full paths are present.
  if (TARGET_APP_PATH_MARKERS.some((m) => rawFile.toLowerCase().includes(m.replace(/\\/g, "/")))) {
    return "app";
  }
  if (FRAMEWORK_PATH_MARKERS.some((m) => lowerFile.includes(m))) {
    return "framework";
  }
  if (STDLIB_PATH_MARKERS.some((m) => lowerFile.includes(m))) {
    return "stdlib";
  }

  // Handle disambiguated `<file>:<func>` collisions (e.g. uvicorn's main.py:run).
  const qualified = base ? `${base}:${funcName}` : funcName;
  if (FRAMEWORK_QUALIFIED_PREFIXES.some((prefix) => qualified.startsWith(prefix))) {
    return "framework";
  }

  // Python stdlib logger methods commonly appear as `__init__.py:Logger.*`.
  if (
    base === "__init__.py" &&
    (funcName.startsWith("Logger.") ||
      funcName.startsWith("Handler.") ||
      funcName.startsWith("StreamHandler.") ||
      funcName.startsWith("Formatter.") ||
      funcName.startsWith("Manager.") ||
      funcName === "getLogger")
  ) {
    return "stdlib";
  }

  if (base && FRAMEWORK_FILES.has(base)) {
    return "framework";
  }

  if (base && STDLIB_FILES.has(base)) {
    return "stdlib";
  }

  // Check raw string fallback for `<frozen ...>` or `uvicorn`/`starlette`/`fastapi`/`anyio`.
  const lowerRaw = frame.raw.toLowerCase();
  if (lowerRaw.includes("<frozen ")) {
    return "stdlib";
  }
  if (
    lowerRaw.includes("uvicorn") ||
    lowerRaw.includes("starlette") ||
    lowerRaw.includes("fastapi") ||
    lowerRaw.includes("anyio") ||
    lowerRaw.includes("pydantic") ||
    lowerRaw.includes("h11")
  ) {
    return "framework";
  }

  return "app";
}

/**
 * Convenience helper for classifying a normalized `function` key from `profiler.diff`
 * (format: `<basename>:<function>` or `<basename>:<function>:<line>`).
 */
export function classifyFunctionKey(functionKey: string): FrameCategory {
  if (functionKey.startsWith("tid:")) {
    return "thread";
  }
  if (functionKey.startsWith("<task>:")) {
    return "async";
  }
  const firstColon = functionKey.indexOf(":");
  if (firstColon <= 0) {
    return "app";
  }
  const file = functionKey.slice(0, firstColon);
  const rest = functionKey.slice(firstColon + 1);
  // Strip optional trailing `:<line>` if present.
  const lastColon = rest.lastIndexOf(":");
  const name =
    lastColon > 0 && /^\d+$/.test(rest.slice(lastColon + 1))
      ? rest.slice(0, lastColon)
      : rest;

  return classifyFrame({
    raw: functionKey,
    name,
    file,
    kind: "sync",
  });
}

/** Human-readable labels for UI chips, legends, and tooltips. */
export const CATEGORY_LABELS: Record<FrameCategory, string> = {
  root: "Root",
  thread: "Thread root",
  async: "Async task",
  app: "Your code",
  stdlib: "Stdlib / asyncio",
  framework: "Framework / 3rd-party",
};

/** Returns true for categories considered background/plumbing in "Focus on my code". */
export function isCollapsibleCategory(category: FrameCategory): boolean {
  return category === "framework" || category === "stdlib";
}
