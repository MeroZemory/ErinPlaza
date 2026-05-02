import "server-only";

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { auth } from "../auth";

const STORE_PATH = path.join(process.cwd(), ".data", "auth-users.json");

export type AuthProfile = {
  provider: "google";
  providerAccountId: string;
  nickname: string;
  world: string;
  emailLabel: string;
  name?: string;
  image?: string;
  createdAt: string;
  updatedAt: string;
};

type Store = {
  users: AuthProfile[];
};

type GoogleIdentity = {
  providerAccountId: string;
  emailLabel: string;
  name?: string;
  image?: string;
};

async function readStore(): Promise<Store> {
  try {
    return JSON.parse(await readFile(STORE_PATH, "utf8")) as Store;
  } catch {
    return { users: [] };
  }
}

async function writeStore(store: Store) {
  await mkdir(path.dirname(STORE_PATH), { recursive: true });
  await writeFile(STORE_PATH, `${JSON.stringify(store, null, 2)}\n`, "utf8");
}

function publicProfile(profile: AuthProfile) {
  return {
    nickname: profile.nickname,
    world: profile.world,
    emailLabel: profile.emailLabel,
  };
}

export type PublicProfile = ReturnType<typeof publicProfile>;

export type AuthState = {
  profile: PublicProfile | null;
  needsProfile: boolean;
  accountLabel: string | null;
};

async function getGoogleIdentity(): Promise<GoogleIdentity | null> {
  const session = await auth();
  const user = session?.user as
    | (NonNullable<typeof session>["user"] & {
        provider?: string;
        providerAccountId?: string;
      })
    | undefined;

  if (!user?.email) return null;

  return {
    providerAccountId: user.providerAccountId || user.id || user.email,
    emailLabel: user.email,
    name: user.name ?? undefined,
    image: user.image ?? undefined,
  };
}

export async function getCurrentAuthState(): Promise<AuthState> {
  const identity = await getGoogleIdentity();
  if (!identity) return { profile: null, needsProfile: false, accountLabel: null };

  const store = await readStore();
  const profile = store.users.find((user) => user.providerAccountId === identity.providerAccountId);
  return profile
    ? { profile: publicProfile(profile), needsProfile: false, accountLabel: profile.emailLabel }
    : { profile: null, needsProfile: true, accountLabel: identity.emailLabel };
}

export async function completeGoogleProfile(input: { nickname: string; world: string }) {
  const identity = await getGoogleIdentity();
  if (!identity) {
    throw new Error("Google 로그인 확인이 필요합니다.");
  }

  const now = new Date().toISOString();
  const store = await readStore();
  const existingIndex = store.users.findIndex((user) => user.providerAccountId === identity.providerAccountId);
  const nextProfile: AuthProfile = {
    provider: "google",
    providerAccountId: identity.providerAccountId,
    nickname: input.nickname,
    world: input.world,
    emailLabel: identity.emailLabel,
    name: identity.name,
    image: identity.image,
    createdAt: existingIndex >= 0 ? store.users[existingIndex].createdAt : now,
    updatedAt: now,
  };

  if (existingIndex >= 0) store.users[existingIndex] = nextProfile;
  else store.users.push(nextProfile);

  await writeStore(store);
  return publicProfile(nextProfile);
}
