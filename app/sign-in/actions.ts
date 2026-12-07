"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { configured, env } from "../../lib/database";
import { session } from "../../lib/session";

export async function authenticate(form: FormData) {
  if (!configured()) redirect("/");
  const credentials = z.object({ email: z.email(), password: z.string().min(8).max(128) })
    .safeParse({ email: form.get("email"), password: form.get("password") });
  if (!credentials.success) redirect("/sign-in?message=invalid");
  const db = await session();
  const signup = form.get("intent") === "signup";
  const result = signup
    ? await db.auth.signUp({ ...credentials.data, options: { emailRedirectTo: new URL("/auth/confirm", env("APP_URL")).href } })
    : await db.auth.signInWithPassword(credentials.data);
  if (result.error) redirect("/sign-in?message=failed");
  if (!result.data.session) redirect("/sign-in?message=check");
  redirect("/workspace");
}
