import "server-only";

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";

const SESSION_COOKIE = "erinplaza_session";
const PENDING_COOKIE = "erinplaza_pending_provider";
const GOOGLE_DEMO_ID = "google-demo:millesian";
const STORE_PATH = path.join(process.cwd(), ".data", "auth-users.json");

export type AuthProfile = {
  provider: "google-demo";
  providerAccountId: string;
  nickname: string;
  world: string;
  emailLabel: string;
  createdAt: string;
  updatedAt: string;
};

type Store = {
  users: AuthProfile[];
};

type SessionPayload = {
  sub: string;
  provider: "google-demo";
  iat: number;
};

function authSecret() {
  const secret = process.env.AUTH_SECRET;
  if (secret) return secret;
  if (process.env.NODE_ENV === "production") {
    throw new Error("AUTH_SECRET is required in production");
  }
  return "erinplaza-dev-secret-change-before-production";
}

function sign(value: string) {
  return createHmac("sha256", authSecret()).update(value).digest("base64url");
}

function encodeSession(payload: SessionPayload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${body}.${sign(body)}`;
}

function decodeSession(value: string | undefined): SessionPayload | null {
  if (!value) return null;
  const [body, signature] = value.split(".");
  if (!body || !signature) return null;
  const expected = sign(body);
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  try {
    return JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SessionPayload;
  } catch {
    return null;
  }
}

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

function sessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  };
}

export type PublicProfile = ReturnType<typeof publicProfile>;

export async function getCurrentProfile(): Promise<PublicProfile | null> {
  const cookieStore = await cookies();
  const payload = decodeSession(cookieStore.get(SESSION_COOKIE)?.value);
  if (!payload) return null;
  const store = await readStore();
  const profile = store.users.find((user) => user.providerAccountId === payload.sub);
  return profile ? publicProfile(profile) : null;
}

export async function beginGoogleDemoSession() {
  const store = await readStore();
  const profile = store.users.find((user) => user.providerAccountId === GOOGLE_DEMO_ID);
  const cookieStore = await cookies();

  if (!profile) {
    cookieStore.set(PENDING_COOKIE, GOOGLE_DEMO_ID, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 10,
    });
    return { status: "needs_profile" as const };
  }

  cookieStore.set(
    SESSION_COOKIE,
    encodeSession({ sub: profile.providerAccountId, provider: "google-demo", iat: Date.now() }),
    sessionCookieOptions(),
  );
  cookieStore.delete(PENDING_COOKIE);
  return { status: "signed_in" as const, profile: publicProfile(profile) };
}

export async function completeGoogleDemoProfile(input: { nickname: string; world: string }) {
  const cookieStore = await cookies();
  const pending = cookieStore.get(PENDING_COOKIE)?.value;
  if (pending !== GOOGLE_DEMO_ID) {
    throw new Error("Google 로그인 확인이 필요합니다.");
  }

  const now = new Date().toISOString();
  const store = await readStore();
  const existingIndex = store.users.findIndex((user) => user.providerAccountId === GOOGLE_DEMO_ID);
  const nextProfile: AuthProfile = {
    provider: "google-demo",
    providerAccountId: GOOGLE_DEMO_ID,
    nickname: input.nickname,
    world: input.world,
    emailLabel: "Google 계정 연결됨",
    createdAt: existingIndex >= 0 ? store.users[existingIndex].createdAt : now,
    updatedAt: now,
  };

  if (existingIndex >= 0) store.users[existingIndex] = nextProfile;
  else store.users.push(nextProfile);

  await writeStore(store);
  cookieStore.set(
    SESSION_COOKIE,
    encodeSession({ sub: GOOGLE_DEMO_ID, provider: "google-demo", iat: Date.now() }),
    sessionCookieOptions(),
  );
  cookieStore.delete(PENDING_COOKIE);
  return publicProfile(nextProfile);
}

export async function clearSession() {
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE);
  cookieStore.delete(PENDING_COOKIE);
}
