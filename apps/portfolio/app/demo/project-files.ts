const privateNames = new Set([
  "node_modules", ".next", ".vite", ".cache", ".turbo", ".vercel", ".git", ".github", ".ssh",
  ".aws", "dist", "build", "coverage", "out", "reports", "test-results", "playwright-report",
  ".codex", ".agents", ".npmrc", ".netrc", ".git-credentials", "credentials.json", "secrets.json",
]);

export function isPrivateProjectEntry(name: string) {
  const lower = name.toLowerCase();
  return privateNames.has(lower) ||
    (lower !== ".env.example" && (lower === ".env" || lower.startsWith(".env."))) ||
    /\.(?:key|pem|pfx|p12)$/i.test(lower);
}
