import { NextResponse, type NextRequest } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { session } from "../../../lib/session";

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const db = await session();
  const code = params.get("code");
  const hash = params.get("token_hash");
  const type = params.get("type");
  const result = code ? await db.auth.exchangeCodeForSession(code) :
    hash && type === "email" ? await db.auth.verifyOtp({ token_hash: hash, type: type as EmailOtpType }) : null;
  return NextResponse.redirect(new URL(result && !result.error ? "/workspace" : "/sign-in?confirmation=failed", request.url));
}
