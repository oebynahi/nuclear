"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { configured, env } from "../../lib/database";
import { session } from "../../lib/session";
import { authErrorMessage } from "./feedback";

export async function authenticate(form: FormData) {
  if (!configured()) redirect("/");
  const credentials = z.object({ email: z.string().trim().pipe(z.email()), password: z.string().min(8).max(128) })
    .safeParse({ email: form.get("email"), password: form.get("password") });
  if (!credentials.success) redirect("/sign-in?message=invalid");
  const db = await session();
  const signup = form.get("intent") === "signup";
  const result = signup
    ? await db.auth.signUp({ ...credentials.data, options: { emailRedirectTo: new URL("/auth/confirm", env("APP_URL")).href } })
    : await db.auth.signInWithPassword(credentials.data);
  if (result.error) {
    console.warn("scout_auth_failed", {
      action: signup ? "signup" : "signin",
      code: result.error.code,
      status: result.error.status,
    });
    redirect(`/sign-in?message=${authErrorMessage(result.error, signup)}`);
  }
  if (!result.data.session) redirect("/sign-in?message=check");
  redirect("/workspace");
}
