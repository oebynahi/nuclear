import { Theme, Button, Card, TextField } from "@radix-ui/themes";
import { Crosshair2Icon as Compass, ArrowTopRightIcon as MoveUpRight } from "@radix-ui/react-icons";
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
  return <Theme accentColor="jade" grayColor="slate"><main className="auth-page">
    <Card className="auth-card">
      <div className="brand"><span className="brand-mark"><Compass width={22} height={22} /></span><strong>Scout</strong></div>
      <h1>Your internship workspace</h1>
      <p>Sign in or create an account to set up your background search.</p>
      {feedback && <p role="status" className="feedback">{feedback}</p>}
      <form action={authenticate}>
        <label>Email<TextField.Root type="email" name="email" required autoComplete="email" /></label>
        <label>Password<TextField.Root type="password" name="password" minLength={8} maxLength={128} required autoComplete="current-password" /></label>
        <div className="button-row"><Button type="submit" className="primary" name="intent" value="signin">Sign in <MoveUpRight width={16} height={16} /></Button><Button type="submit" variant="surface" className="secondary" name="intent" value="signup">Create account</Button></div>
      </form>
    </Card>
  </main></Theme>;
}
