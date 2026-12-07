export const authMessages = {
  invalid: "Enter a valid email and a password with at least eight characters.",
  failed: "Could not sign in. Check your email and password and try again.",
  signup_failed: "Could not create your account. Try again or sign in if you already have an account.",
  signup_disabled: "Account creation is currently disabled for this workspace.",
  email_restricted: "This workspace cannot send a confirmation email to that address. Use an email on the Supabase project team or ask the workspace owner to configure email delivery.",
  email_invalid: "Enter a valid email address.",
  email_unconfirmed: "Confirm your email before signing in. Check your inbox and spam folder.",
  weak_password: "Choose a stronger password. Try a longer password with a mix of letters, numbers, and symbols.",
  rate_limited: "Too many authentication attempts or confirmation emails. Wait a while, then try again.",
  check: "Check your email for a link to confirm your account.",
} as const;

type ErrorMessage = Exclude<keyof typeof authMessages, "invalid" | "check">;
const messagesByCode: ReadonlyMap<string, ErrorMessage> = new Map([
  ["signup_disabled", "signup_disabled"],
  ["email_provider_disabled", "signup_disabled"],
  ["email_address_not_authorized", "email_restricted"],
  ["email_address_invalid", "email_invalid"],
  ["email_not_confirmed", "email_unconfirmed"],
  ["weak_password", "weak_password"],
  ["over_email_send_rate_limit", "rate_limited"],
  ["over_request_rate_limit", "rate_limited"],
]);

export function authErrorMessage(error: { code?: string; status?: number }, signup: boolean): ErrorMessage {
  return messagesByCode.get(error.code ?? "") ??
    (error.status === 429 ? "rate_limited" : signup ? "signup_failed" : "failed");
}
