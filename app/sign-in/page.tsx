import { Compass, MoveUpRight } from "lucide-react";
import { redirect } from "next/navigation";
import { configured } from "../../lib/database";
import { authenticate } from "./actions";
import { authMessages } from "./feedback";

export const dynamic = "force-dynamic";

export default async function SignIn({ searchParams }: { searchParams: Promise<{ message?: string; confirmation?: string }> }) {
  if (!configured()) redirect("/");
  const { message, confirmation } = await searchParams;
  const feedback = confirmation
    ? "The confirmation link could not be verified."
    : message && Object.hasOwn(authMessages, message) ? authMessages[message as keyof typeof authMessages] : undefined;
  return <main className="auth-page">
    <section className="auth-card">
      <div className="brand"><span className="brand-mark"><Compass size={22} /></span><strong>scout<span>.</span></strong></div>
      <h1>Your internship workspace</h1>
      <p>Sign in or create an account to set up your background search.</p>
      {feedback && <p role="status" className="feedback">{feedback}</p>}
      <form action={authenticate}>
        <label>Email<input type="email" name="email" required autoComplete="email" /></label>
        <label>Password<input type="password" name="password" minLength={8} maxLength={128} required autoComplete="current-password" /></label>
        <div className="button-row"><button className="primary" name="intent" value="signin">Sign in <MoveUpRight size={16} /></button><button className="secondary" name="intent" value="signup">Create account</button></div>
      </form>
    </section>
  </main>;
}
