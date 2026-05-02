import NextAuth from "next-auth";
import Google from "next-auth/providers/google";

export const {
  handlers: { GET, POST },
  auth,
  signIn,
  signOut,
} = NextAuth({
  trustHost: true,
  session: {
    strategy: "jwt",
  },
  providers: [Google],
  callbacks: {
    async signIn({ account, profile }) {
      if (account?.provider !== "google") return true;
      return profile?.email_verified !== false;
    },
    async jwt({ token, account, profile }) {
      if (account?.provider === "google") {
        token.provider = account.provider;
        token.providerAccountId = account.providerAccountId;
      }
      if (profile?.email) token.email = profile.email;
      if (profile?.name) token.name = profile.name;
      if (profile?.picture) token.picture = String(profile.picture);
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        const user = session.user as typeof session.user & {
          provider?: string;
          providerAccountId?: string;
        };
        user.id = String(token.providerAccountId ?? token.sub ?? token.email ?? "");
        user.provider = typeof token.provider === "string" ? token.provider : "google";
        user.providerAccountId =
          typeof token.providerAccountId === "string" ? token.providerAccountId : String(token.sub ?? token.email ?? "");
      }
      return session;
    },
  },
});
