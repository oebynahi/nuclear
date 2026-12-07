import { Compass, MoveUpRight } from "lucide-react";
import { redirect } from "next/navigation";
import { configured } from "../../lib/database";
import { authenticate } from "./actions";

export const dynamic = "force-dynamic";

export default async function SignIn({ searchParams }: { searchParams: Promise<{ message?: string; confirmation?: string }> }) {
  if (!configured()) redirect("/");
  const { message, confirmation } = await searchParams;
  const messages: Record<string, string> = {
    invalid: "Enter a valid email and a password with at least eight characters.",
    failed: "Authentication failed. Check your credentials or try again.",
    check: "Check your email for a link to confirm your account.",
  };
  return <main className="auth-page">
    <section className="auth-card">
      <div className="brand"><span className="brand-mark"><Compass size={22} /></span><strong>scout<span>.</span></strong></div>
      <h1>Your internship workspace</h1>
      <p>Sign in or create an account to set up your background search.</p>
      {(message && messages[message] || confirmation) && <p role="status" className="feedback">{confirmation ? "The confirmation link could not be verified." : messages[message!]}</p>}
      <form action={authenticate}>
        <label>Email<input type="email" name="email" required autoComplete="email" /></label>
        <label>Password<input type="password" name="password" minLength={8} maxLength={128} required autoComplete="current-password" /></label>
        <div className="button-row"><button className="primary" name="intent" value="signin">Sign in <MoveUpRight size={16} /></button><button className="secondary" name="intent" value="signup">Create account</button></div>
      </form>
    </section>
  </main>;
}
