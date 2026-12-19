import NextAuth from "next-auth"
import { PrismaAdapter } from "@auth/prisma-adapter"

import authConfig from "./auth.config"
import { db } from "./lib/db";
import { isGuestSignInEnabled } from "@/lib/development-auth";
import { canAuthorizeOAuthSignIn, normalizedEmail } from "@/lib/oauth-account-linking";

export const { auth, handlers, signIn, signOut } = NextAuth({
  callbacks: {
    async signIn({ user, account, profile }) {
      if (!user || !account) return false;

      if (account.provider === "guest") {
        return isGuestSignInEnabled();
      }

      return canAuthorizeOAuthSignIn(
        db,
        {
          provider: account.provider,
          providerAccountId: account.providerAccountId,
        },
        { email: user.email },
        profile,
      );
    },

    async jwt({ token }) {
      if(!token.sub) return token;
      const existingUser = await db.user.findUnique({ where: { id: token.sub }, select: { id: true, name: true, email: true, role: true } })

      if(!existingUser) return token;

      token.name = existingUser.name;
      token.email = existingUser.email;
      token.role = existingUser.role;

      return token;
    },

    async session({ session, token }) {
      // Attach the user ID from the token to the session
    if(token.sub  && session.user){
      session.user.id = token.sub
    } 

    if(token.sub && session.user){
      session.user.role = token.role
    }

    return session;
    },
  },
  
  adapter: {
    ...PrismaAdapter(db),
    // Auth.js supplies emailVerified and snake_case token fields. Keep the
    // existing Prisma schema and translate the fields at the adapter boundary.
    async createUser({ name, email, image }) {
      const canonicalEmail = normalizedEmail(email);
      if (!canonicalEmail) throw new Error("OAuth user requires an email");

      const user = await db.user.create({ data: { name, email: canonicalEmail, image } });
      return { ...user, emailVerified: null };
    },
    async linkAccount(account) {
      await db.account.create({
        data: {
          userId: account.userId,
          type: account.type,
          provider: account.provider,
          providerAccountId: account.providerAccountId,
          refreshToken: account.refresh_token,
          accessToken: account.access_token,
          expiresAt: account.expires_at,
          tokenType: account.token_type,
          scope: account.scope,
          idToken: account.id_token,
          sessionState: typeof account.session_state === "string" ? account.session_state : null,
        },
      });
    },
  },
  session: { strategy: "jwt" },
  ...authConfig,
})
