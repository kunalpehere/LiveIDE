import type { Profile } from "next-auth";

const githubApi = "https://api.github.com";

export async function requestGitHubOAuthProfile({ tokens }: {
  tokens: { access_token?: string };
}): Promise<Profile> {
  if (!tokens.access_token) throw new Error("GitHub did not issue an access token");

  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${tokens.access_token}`,
    "User-Agent": "LiveIDE",
  };
  const response = await fetch(`${githubApi}/user`, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error("GitHub user request failed");

  const identity = await response.json();
  if (typeof identity?.id !== "number" || !Number.isSafeInteger(identity.id) || identity.id <= 0) {
    throw new Error("GitHub did not return a valid user ID");
  }

  const email = await requestVerifiedPrimaryEmail(headers);
  return {
    id: identity.id,
    name: identity.name,
    login: identity.login,
    avatar_url: identity.avatar_url,
    email,
    email_verified: email !== null,
  };
}

async function requestVerifiedPrimaryEmail(headers: HeadersInit): Promise<string | null> {
  try {
    const signal = AbortSignal.timeout(5000);
    for (let page = 1; ; page += 1) {
      const response = await fetch(`${githubApi}/user/emails?per_page=100&page=${page}`, {
        headers,
        redirect: "error",
        signal,
      });
      if (!response.ok) return null;
      const emails: unknown = await response.json();
      if (!Array.isArray(emails)) return null;

      const primary = emails.filter(entry => entry?.primary === true);
      if (primary.length > 0) {
        const entry = primary[0];
        return primary.length === 1 && entry.verified === true && typeof entry.email === "string"
          ? entry.email.trim() || null
          : null;
      }
      if (!response.headers.get("link")?.includes('rel="next"')) return null;
    }
  } catch {
    // Exact linked accounts can still sign in when email verification is unavailable.
    return null;
  }
}
