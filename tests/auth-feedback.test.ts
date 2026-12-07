import assert from "node:assert/strict";
import test from "node:test";
import { authErrorMessage } from "../app/sign-in/feedback";

test("signup errors explain configuration and rate limits without exposing raw provider details", () => {
  assert.equal(authErrorMessage({ code: "email_address_not_authorized" }, true), "email_restricted");
  assert.equal(authErrorMessage({ code: "signup_disabled" }, true), "signup_disabled");
  assert.equal(authErrorMessage({ code: "weak_password" }, true), "weak_password");
  assert.equal(authErrorMessage({ status: 429 }, true), "rate_limited");
  assert.equal(authErrorMessage({ code: "unexpected_failure" }, true), "signup_failed");
});

test("sign-in prompts unconfirmed users to check email and keeps invalid credentials generic", () => {
  assert.equal(authErrorMessage({ code: "email_not_confirmed" }, false), "email_unconfirmed");
  assert.equal(authErrorMessage({ code: "invalid_credentials" }, false), "failed");
});
