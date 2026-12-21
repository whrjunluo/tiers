import type { ErrorCategory } from "@tiers/contracts";

export type ProviderMode = "review" | "delegate";

export type CanonicalProviderEvent =
  | { type: "started"; agent: string; family: string; timestamp: string }
  | { type: "message_delta"; agent: string; text: string }
  | {
      type: "completed";
      agent: string;
      sessionId: string | null;
      message: string;
      durationMs: number;
    }
  | {
      type: "failed";
      agent: string;
      errorCategory: ErrorCategory;
      errorDetail: string;
      durationMs: number;
    }
  | { type: "cancelled"; agent: string; durationMs: number };

export interface ProviderBuildInput {
  prompt: string;
  promptFilePath?: string;
  cwd: string;
  mode: ProviderMode;
  model?: string;
  sessionId?: string;
  useStdin: boolean;
}

export interface BuiltCommandSpec {
  args: string[];
  env?: Record<string, string>;
  stdinText?: string;
  streaming?: boolean;
  sentinelType?: string;
}

export interface ProviderParseContext {
  stdoutLines: string[];
  rawStdout: string;
  rawStderr: string;
  exitCode: number | null;
}

export interface ProviderParsedOutput {
  ok: boolean;
  sessionId: string | null;
  message: string;
  errorDetail?: string;
}

export interface ProviderAdapter {
  readonly id: string;
  readonly aliases: readonly string[];
  readonly binary: string;
  readonly family: string;
  readonly source?: "builtin" | "custom";
  readonly displayName?: string;
  readonly description?: string;
  readonly homepage?: string;
  readonly installCommand?: string;
  readonly upgradeCommand?: string;
  readonly deprecatedNote?: string;
  readonly autoEligible: boolean;
  readonly supportsResume: boolean;
  readonly supportsStdinPrompt: boolean;
  readonly supportsPromptFile?: boolean;
  probeReviewCapability?: (binaryPath: string) => Promise<boolean>;
  buildCommand: (input: ProviderBuildInput) => BuiltCommandSpec;
  parseOutput: (ctx: ProviderParseContext) => ProviderParsedOutput;
}

export interface ProviderInvokeRequest {
  prompt: string;
  cwd: string;
  mode: ProviderMode;
  model?: string;
  sessionId?: string;
  timeoutMs: number;
  signal?: AbortSignal;
  onEvent?: (event: CanonicalProviderEvent) => void;
}

export interface ProviderInvokeResult {
  agent: string;
  family: string;
  success: boolean;
  sessionId: string | null;
  message: string;
  durationMs: number;
  errorCategory?: ErrorCategory;
  errorDetail?: string;
  stderrTail: string;
  cancelled: boolean;
  timedOut: boolean;
}
