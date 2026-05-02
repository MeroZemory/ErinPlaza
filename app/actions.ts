"use server";

import { z } from "zod";
import { signIn, signOut } from "../auth";
import { completeGoogleProfile } from "../lib/auth-store";

const ProfileSchema = z.object({
  nickname: z.string().trim().min(2, "닉네임은 2자 이상이어야 합니다.").max(18, "닉네임은 18자 이하로 입력하세요."),
  world: z.enum(["류트", "만돌린", "하프", "울프"]),
  rulesAccepted: z.literal(true),
});

export async function signInWithGoogle() {
  await signIn("google", { redirectTo: "/" });
}

export async function completeProfile(input: unknown) {
  const parsed = ProfileSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false as const,
      message: parsed.error.issues[0]?.message ?? "입력값을 확인해주세요.",
    };
  }

  const profile = await completeGoogleProfile(parsed.data);
  return { ok: true as const, profile };
}

export async function signOutUser() {
  await signOut({ redirectTo: "/" });
}
