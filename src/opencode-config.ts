/**
 * Generates OpenCode's config JSON from kagent's compiled ModelConfig.
 *
 * kagent injects the real model credential via the egress gateway: the
 * OPENAI_API_KEY / ANTHROPIC_API_KEY env var arrives as a placeholder in the
 * actor, and the egress proxy replaces the Authorization / x-api-key header
 * on requests to the ModelConfig's base URL with the real credential. So
 * OpenCode only needs a non-empty key configured to make the provider
 * usable; "{env:OPENAI_API_KEY}" substitution reads the placeholder at
 * runtime and sends it as the bearer token, which the gateway swaps.
 */
export interface ModelLike {
  model: string;
  providerName: string;
  provider: Record<string, unknown>;
  headers?: Record<string, string>;
}

export interface OpenCodeConfigDoc {
  $schema: string;
  model: string;
  default_agent?: string;
  update: string;
  agents?: Record<string, unknown>;
  permissions?: Array<{ action: string; resource: string; effect: string }>;
  providers: Record<string, unknown>;
}

/** Provider package (API dialect) per kagent provider discriminator. */
const PROVIDER_PACKAGE: Record<string, string> = {
  openai: "@opencode/ai/providers/openai-compatible",
  azure_openai: "@opencode/ai/providers/azure/chat",
  anthropic: "@opencode/ai/providers/anthropic-compatible",
  gemini_vertex_ai: "@opencode/ai/providers/google",
  gemini: "@opencode/ai/providers/google",
  bedrock: "@opencode/ai/providers/amazon-bedrock",
  ollama: "@opencode/ai/providers/openai-compatible",
  mistral: "@opencode/ai/providers/mistral",
  foundry: "@opencode/ai/providers/openai-compatible",
};

export function buildOpenCodeConfig(model: ModelLike, opts: { systemPrompt?: string; agentName?: string }): string {
  const baseUrl = (model.provider.base_url ?? model.provider.baseUrl ?? "") as string;
  if (!baseUrl) throw new Error(`model config ${model.providerName} has no base_url`);
  const providerId = `kagent-${model.providerName || "openai"}`;
  const pkg = PROVIDER_PACKAGE[model.providerName] ?? "@opencode/ai/providers/openai-compatible";
  // The egress gateway injects the credential into the Authorization header,
  // so the configured key only needs to make the provider usable. OpenCode's
  // env substitution keeps the placeholder out of the process environment.
  const apiKeyEnv = model.providerName === "anthropic" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY";

  const doc: OpenCodeConfigDoc = {
    $schema: "https://opencode.ai/config.json",
    model: `${providerId}/${model.model}`,
    // Server mode never updates; the check would probe the network.
    update: "disable",
    // The actor is checkpointed per turn and every restore re-does startup
    // discovery. Nothing in these lists exists in the actor, so discovery is
    // pure cost under gVisor (the kagent-integrated MCP servers would be
    // configured through kagent's own modelconfig pipeline, not here).
    instructions: [],
    skills: [],
    commands: {},
    // gVisor's filewatcher is expensive; the actor's workspace is quiescent
    // between turns anyway.
    watcher: false,
    // Spawning language servers per prompt is pure cost in the headless actor;
    // none of the source they index exists there.
    lsp: false,
    // No timers/cron in the headless actor; kagent owns scheduling.
    automations: false,
    // Undo/revert snapshots are kagent-side (task history); OpenCode's
    // per-step file snapshots only burn IO in the actor.
    snapshots: false,
    // Server mode has nobody to answer a permission prompt, and the deny-all
    // fallback otherwise blocks every edit/bash. Allow the coding tools.
    permissions: [
      { action: "edit", resource: "**", effect: "allow" },
      { action: "read", resource: "**", effect: "allow" },
      { action: "bash", resource: "*", effect: "allow" },
      { action: "webfetch", resource: "*", effect: "allow" },
      { action: "external_directory", resource: "*", effect: "allow" },
    ],
    providers: {
      [providerId]: {
        name: "kagent model",
        package: pkg,
        settings: {
          baseURL: baseUrl,
          apiKey: `{env:${apiKeyEnv}}`,
        },
        // Explicit models; no discovery probe at startup (the discovery
        // block is opt-in, but spelling the model out keeps it that way).
        models: {
          [model.model]: {
            name: model.model,
            limit: { context: 200000, output: 32000 },
          },
        },
      },
    },
  };

  // kagent's AgentTemplate system prompt overrides the built-in "build"
  // agent's prompt, which already carries OpenCode's coding-tool guidance.
  if (opts.systemPrompt) {
    doc.agents = {
      build: {
        description: opts.agentName ?? "kagent coding agent",
        system: opts.systemPrompt,
      },
    };
  }

  // Headless turns should not spend model calls on titles: disable the
  // title-generation agent. (omp needed PI_NO_TITLE=1 for the same reason.)
  doc.agents = {
    ...(doc.agents ?? {}),
    title: { disabled: true },
  };

  return JSON.stringify(doc, null, 2);
}
