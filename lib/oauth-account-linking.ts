import type { Profile } from "next-auth";

interface OAuthUser {
  email?: string | null;
}

interface OAuthAccount {
  provider: string;
  providerAccountId: string;
}

export interface OAuthLinkingDatabase {
  account: {
    findUnique(args: {
      where: {
        provider_providerAccountId: {
          provider: string;
          providerAccountId: string;
        };
      };
    }): Promise<unknown | null>;
  };
  user: {
    findFirst(args: {
      where: { email: { equals: string; mode: "insensitive" } };
      select: { id: true };
    }): Promise<unknown | null>;
  };
}

export function normalizedEmail(email: unknown): string | null {
  if (typeof email !== "string") return null;
  const normalized = email.trim().toLowerCase();
  return normalized || null;
}

export async function canAuthorizeOAuthSignIn(
  db: OAuthLinkingDatabase,
  account: OAuthAccount,
  user: OAuthUser,
  profile: Profile | null | undefined,
): Promise<boolean> {
  const exactAccount = await db.account.findUnique({
    where: {
      provider_providerAccountId: {
        provider: account.provider,
        providerAccountId: account.providerAccountId,
      },
    },
  });
  if (exactAccount) return true;

  if (account.provider !== "google" && account.provider !== "github") return false;

  const email = normalizedEmail(user.email);
  if (!email || email !== normalizedEmail(profile?.email) || profile?.email_verified !== true) return false;

  // An exact provider/account pair is handled above. A same-email match must
  // never create or transfer a provider account to an existing local user.
  return (await db.user.findFirst({
    where: { email: { equals: email, mode: "insensitive" } },
    select: { id: true },
  })) === null;
}
