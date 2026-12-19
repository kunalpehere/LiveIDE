import { generateKeyPair, SignJWT } from "jose";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => ({
  db: (await import("@/lib/mock-db")).mockDb,
}));

const origin = "http://localhost:3000";
const google = "https://accounts.google.com";
const { privateKey } = await generateKeyPair("RS256");

function cookieHeader(response: Response) {
  return response.headers.getSetCookie()
    .map(cookie => cookie.split(";")[0])
    .filter(cookie => !cookie.endsWith("="))
    .join("; ");
}

type Identity = {
  provider: "github" | "google";
  id: number;
  email?: string | null;
  verified?: boolean;
  githubEmails?: unknown;
  emailStatus?: number;
};

async function signIn(identity: Identity, sessionCookie = "") {
  const { GET, POST } = await import("@/app/api/auth/[...nextauth]/route");
  const { provider, id, email, verified, githubEmails, emailStatus } = identity;
  let nonce: string | null = null;

  const fetchProvider = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    switch (url.origin + url.pathname) {
      case google + "/.well-known/openid-configuration":
        return Response.json({
          issuer: google,
          authorization_endpoint: google + "/authorize",
          token_endpoint: google + "/token",
          userinfo_endpoint: google + "/userinfo",
          code_challenge_methods_supported: ["S256"],
        });
      case google + "/token": {
        const idToken = await new SignJWT({ email, email_verified: verified, nonce: nonce ?? undefined })
          .setProtectedHeader({ alg: "RS256" })
          .setSubject(String(id))
          .setIssuer(google)
          .setAudience("google-client")
          .setIssuedAt()
          .setExpirationTime("5m")
          .sign(privateKey);
        return Response.json({ access_token: "google-token", token_type: "bearer", id_token: idToken });
      }
      case "https://github.com/login/oauth/access_token":
        return Response.json({ access_token: "github-token", token_type: "bearer", scope: "read:user,user:email" });
      case "https://api.github.com/user":
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer github-token");
        return Response.json({ id, login: "fixture", email, email_verified: true });
      case "https://api.github.com/user/emails":
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer github-token");
        return Response.json(githubEmails ?? [], { status: emailStatus ?? 200 });
      default:
        throw new Error("Unexpected provider request");
    }
  });
  vi.stubGlobal("fetch", fetchProvider);

  const csrf = await GET(new NextRequest(`${origin}/api/auth/csrf`));
  const { csrfToken } = await csrf.json();
  const start = await POST(new NextRequest(`${origin}/api/auth/signin/${provider}`, {
    method: "POST",
    body: new URLSearchParams({ csrfToken }),
    headers: { cookie: cookieHeader(csrf) },
  }));
  const authorization = new URL(start.headers.get("location")!);
  expect(authorization.hostname).toBe(provider === "github" ? "github.com" : "accounts.google.com");
  if (provider === "github") expect(authorization.searchParams.get("scope")).toContain("user:email");
  nonce = authorization.searchParams.get("nonce");

  const callback = new URL(`${origin}/api/auth/callback/${provider}`);
  callback.searchParams.set("code", "fixture-code");
  const state = authorization.searchParams.get("state");
  if (state) callback.searchParams.set("state", state);
  const cookie = [cookieHeader(start), sessionCookie].filter(Boolean).join("; ");
  return GET(new NextRequest(callback, { headers: { cookie } }));
}

async function session(response: Response) {
  const { GET } = await import("@/app/api/auth/[...nextauth]/route");
  return (await GET(new NextRequest(`${origin}/api/auth/session`, {
    headers: { cookie: cookieHeader(response) },
  }))).json();
}

function expectDenied(response: Response, error = "AccessDenied") {
  expect(new URL(response.headers.get("location")!).searchParams.get("error")).toBe(error);
  expect(cookieHeader(response)).not.toContain("authjs.session-token=");
}

const primaryEmail = (email: string, verified = true) => [{ email, primary: true, verified }];

beforeEach(() => {
  vi.stubEnv("AUTH_SECRET", "synthetic-auth-secret-for-oauth-tests");
  vi.stubEnv("NEXTAUTH_SECRET", "");
  vi.stubEnv("AUTH_URL", origin);
  vi.stubEnv("NEXTAUTH_URL", "");
  vi.stubEnv("AUTH_GOOGLE_ID", "google-client");
  vi.stubEnv("AUTH_GOOGLE_SECRET", "google-secret");
  vi.stubEnv("AUTH_GITHUB_ID", "github-client");
  vi.stubEnv("AUTH_GITHUB_SECRET", "github-secret");
  vi.stubEnv("ENABLE_MOCK_DB", "false");
  vi.stubEnv("COLLABORATION_TEST_MODE", "false");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Auth.js OAuth callback and Prisma adapter", () => {
  it("creates a user for verified Google and reuses the exact identity without an email", async () => {
    const { mockDb } = await import("@/lib/mock-db");
    const createUser = vi.spyOn(mockDb.user, "create");
    const createAccount = vi.spyOn(mockDb.account, "create");
    const googleIdentity = { provider: "google", id: 42 } as const;
    const first = await signIn({ ...googleIdentity, email: "Person@Example.com", verified: true });
    const firstSession = await session(first);
    expect(firstSession.user).toMatchObject({ id: expect.any(String), email: "person@example.com" });
    expect(createUser).toHaveBeenCalledWith({ data: {
      name: undefined,
      email: "person@example.com",
      image: undefined,
    } });
    expect(createAccount).toHaveBeenCalledWith({ data: expect.objectContaining({
      provider: "google",
      providerAccountId: "42",
      userId: firstSession.user.id,
      accessToken: "google-token",
      idToken: expect.any(String),
    }) });
    expect((await session(await signIn(googleIdentity))).user.id).toBe(firstSession.user.id);
    expect(createUser).toHaveBeenCalledTimes(1);
    expect(createAccount).toHaveBeenCalledTimes(1);
  });

  it("creates a GitHub user from the verified primary email and reuses the exact identity during an email API failure", async () => {
    const identity = { provider: "github", id: 42 } as const;
    const first = await signIn({
      ...identity,
      email: null,
      githubEmails: primaryEmail("Private@Example.com"),
    });
    const firstSession = await session(first);
    expect(firstSession.user).toMatchObject({ id: expect.any(String), email: "private@example.com" });
    const returning = await signIn({ ...identity, emailStatus: 403 });
    expect((await session(returning)).user.id).toBe(firstSession.user.id);
  });

  it.each<Identity>([
    { provider: "google", id: 51, email: "unverified@example.com", verified: false },
    { provider: "google", id: 52, verified: true },
    { provider: "github", id: 53, email: "public@example.com" },
    { provider: "github", id: 54, githubEmails: primaryEmail("unverified@example.com", false) },
    { provider: "github", id: 55, githubEmails: [{ email: "secondary@example.com", primary: false, verified: true }] },
    { provider: "github", id: 56, emailStatus: 403 },
  ])("rejects a new $provider identity without a verified email", async identity => {
    const { mockDb } = await import("@/lib/mock-db");
    const createUser = vi.spyOn(mockDb.user, "create");
    const createAccount = vi.spyOn(mockDb.account, "create");
    expectDenied(await signIn(identity));
    expect(createUser).not.toHaveBeenCalled();
    expect(createAccount).not.toHaveBeenCalled();
  });

  it.each([
    { id: 61, emails: ["exact@example.com"] },
    { id: 62, emails: ["Mixed@Example.com"] },
    { id: 63, emails: ["Duplicate@Example.com", "DUPLICATE@example.com"] },
  ])("rejects email-only collisions for $emails", async ({ id, emails }) => {
    const { mockDb } = await import("@/lib/mock-db");
    for (const email of emails) await mockDb.user.create({ data: { email } });
    const createUser = vi.spyOn(mockDb.user, "create");
    const createAccount = vi.spyOn(mockDb.account, "create");
    expectDenied(await signIn({
      provider: "google", id, email: emails[0].toLowerCase(), verified: true,
    }));
    expect(createUser).not.toHaveBeenCalled();
    expect(createAccount).not.toHaveBeenCalled();
  });

  it("keeps equal provider IDs separate and rejects an exact identity already owned by another signed-in user", async () => {
    const { mockDb } = await import("@/lib/mock-db");
    const github = { provider: "github", id: 70, githubEmails: primaryEmail("second@example.com") } as const;
    const first = await signIn({ provider: "google", id: 70, email: "first@example.com", verified: true });
    const second = await signIn(github);
    const firstUser = (await session(first)).user;
    const secondUser = (await session(second)).user;
    expect(firstUser.email).toBe("first@example.com");
    expect(secondUser.email).toBe("second@example.com");
    expect(firstUser.id).not.toBe(secondUser.id);
    const createAccount = vi.spyOn(mockDb.account, "create");
    expectDenied(await signIn(github, cookieHeader(first)), "OAuthAccountNotLinked");
    expect(createAccount).not.toHaveBeenCalled();
    expect((await session(await signIn(github))).user.id).toBe(secondUser.id);
  });

  it("rejects a verified GitHub identity with the same email as an existing Google user", async () => {
    const { mockDb } = await import("@/lib/mock-db");
    const email = "cross-provider@example.com";
    const googleResponse = await signIn({ provider: "google", id: 71, email, verified: true });
    expect((await session(googleResponse)).user.email).toBe(email);
    const createAccount = vi.spyOn(mockDb.account, "create");
    expectDenied(await signIn({ provider: "github", id: 71, githubEmails: primaryEmail(email) }));
    expect(createAccount).not.toHaveBeenCalled();
  });
});

describe("Auth.js guest provider registration", () => {
  it.each([
    ["development", "true", true],
    ["development", "false", false],
    ["production", "false", false],
  ] as const)("for NODE_ENV=%s and ENABLE_MOCK_DB=%s, guest availability is %s", async (nodeEnv, mockEnabled, enabled) => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", nodeEnv);
    vi.stubEnv("ENABLE_MOCK_DB", mockEnabled);
    const { GET, POST } = await import("@/app/api/auth/[...nextauth]/route");
    const providers = await (await GET(new NextRequest(`${origin}/api/auth/providers`))).json();
    expect(Object.hasOwn(providers, "guest")).toBe(enabled);

    const csrf = await GET(new NextRequest(`${origin}/api/auth/csrf`));
    const { csrfToken } = await csrf.json();
    const result = await POST(new NextRequest(`${origin}/api/auth/callback/guest`, {
      method: "POST",
      body: new URLSearchParams({ csrfToken }),
      headers: { cookie: cookieHeader(csrf) },
    }));
    if (enabled) {
      expect((await session(result)).user.id).toBe("mock-user-1");
      const signOut = await POST(new NextRequest(`${origin}/api/auth/signout`, {
        method: "POST",
        body: new URLSearchParams({ csrfToken }),
        headers: { cookie: [cookieHeader(csrf), cookieHeader(result)].join("; ") },
      }));
      expect(signOut.headers.getSetCookie()).toEqual(expect.arrayContaining([
        expect.stringMatching(/^authjs\.session-token=;.*Max-Age=0/i),
      ]));
      expect((await session(signOut))?.user).toBeUndefined();
    } else {
      expect(cookieHeader(result)).not.toContain("authjs.session-token=");
    }
  });
});
