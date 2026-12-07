import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { configured, env } from "./database";

export async function session() {
  const store = await cookies();
  return createServerClient(env("NEXT_PUBLIC_SUPABASE_URL"), env("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"), {
    cookies: {
      getAll: () => store.getAll(),
      setAll: values => {
        try {
          for (const { name, value, options } of values) store.set(name, value, options);
        } catch {
          // The proxy refreshes cookies before Server Components run.
        }
      },
    },
  });
}
export async function authenticated() {
  if (!configured()) redirect("/");
  const db = await session();
  const { data: { user } } = await db.auth.getUser();
  if (!user) redirect("/sign-in");
  return { db, user };
}
