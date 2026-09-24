export function stableAuthErrorCode(error) {
  const message = error instanceof Error ? error.message : String(error);

  if (/email not confirmed|email.*unconfirmed/i.test(message)) return 'email_not_confirmed';
  if (/invalid login credentials|invalid credentials|wrong password/i.test(message)) {
    return 'invalid_credentials';
  }
  if (/rate.?limit|too many requests|over_email_send_rate_limit/i.test(message)) {
    return 'rate_limited';
  }
  if (/invalid email|email address.*invalid/i.test(message)) return 'invalid_email';
  if (/load failed|failed to fetch|network|connection/i.test(message)) return 'network_error';
  return 'auth_error';
}
