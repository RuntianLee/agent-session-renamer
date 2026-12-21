export const PLATFORMS = ["codex", "claude-desktop", "claude-cli", "antigravity"];

// Resolves `--platform auto` (or an omitted `--platform`) from runtime
// environment variables injected by the calling agent client. Refuses unknown
// or ambiguous environments so one client never touches another's sessions.
export function resolvePlatform(requested, env = process.env) {
  const value = requested ?? "auto";
  if (value !== "auto") {
    if (!PLATFORMS.includes(value)) {
      throw new Error(`arguments failed: --platform must be one of auto, ${PLATFORMS.join(", ")}`);
    }
    return value;
  }

  const hasAntigravity = Boolean(
    env.ANTIGRAVITY_AGENT || env.ANTIGRAVITY_LS_ADDRESS || env.ANTIGRAVITY_CONVERSATION_ID
  );
  const hasCodex = Boolean(
    env.CODEX_THREAD_ID || env.CODEX_SANDBOX || env.CODEX_SANDBOX_NETWORK_DISABLED || env.CODEX_CI
  );
  const hasClaudeDesktop = Boolean(
    (env.CLAUDE_CODE_ACCOUNT_UUID && env.CLAUDE_CODE_ORGANIZATION_UUID)
    || env.CLAUDE_CODE_ENTRYPOINT === "claude-desktop"
  );
  // CLAUDE_CODE_SSE_PORT is not a signal: the Claude Code IDE extension exports
  // it to every editor terminal, including ones running other clients.
  const hasClaudeCli = !hasClaudeDesktop && Boolean(env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT);

  const detected = [
    hasAntigravity && "antigravity",
    hasCodex && "codex",
    hasClaudeDesktop && "claude-desktop",
    hasClaudeCli && "claude-cli",
  ].filter(Boolean);

  if (detected.length === 1) return detected[0];
  if (detected.length > 1) {
    throw new Error(
      `platform detection failed (ambiguous client environment: ${detected.join(", ")}; pass --platform ${PLATFORMS.join("|")})`
    );
  }
  throw new Error(
    `platform detection failed (unknown client environment; pass --platform ${PLATFORMS.join("|")})`
  );
}
