// Fixed, server-rendered sign-in page. Neither the username nor the credential
// entered by a visitor is reflected in HTML, a URL, a script, or an error.
const messages = Object.freeze({
  invalid: 'Sign-in details not accepted. Check your credentials and try again.',
  limited: 'Too many sign-in attempts. Wait for the cooldown before trying again.',
  unavailable: 'Sign-in is temporarily unavailable. Try again when the service is ready.',
  expired: 'Your session has expired. Sign in again to continue.'
});

export function loginHeaders(res,{passkeyEnabled=false}={}) {
  res.set('Content-Security-Policy',"default-src 'none'; style-src 'self'; font-src 'self'; script-src "+(passkeyEnabled?"'self'":"'none'")+"; connect-src "+(passkeyEnabled?"'self'":"'none'")+"; img-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  res.set('Cache-Control','no-store');
  res.set('Pragma','no-cache');
  res.set('X-Content-Type-Options','nosniff');
  res.set('X-Frame-Options','DENY');
  // Native same-origin POST forms must preserve their Origin header.
  res.set('Referrer-Policy','same-origin');
  res.set('X-Robots-Tag','noindex, nofollow');
  res.set('Strict-Transport-Security','max-age=31536000');
  res.set('Permissions-Policy','camera=(), microphone=(), geolocation=(), payment=()');
  return res;
}

export function renderLoginPage({error,passkeyEnabled=false}={}) {
  const message = typeof error === 'string' && Object.hasOwn(messages,error) ? messages[error] : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign in | Slack AI Agent</title>
<link rel="stylesheet" href="/dashboard-assets/dashboard.css">
${passkeyEnabled?'<script src="/dashboard-assets/passkeys.js" defer></script>':''}
</head>
<body class="login-page">
<a class="skip-link" href="#login-main">Skip to sign in</a>
<main id="login-main" class="login-layout">
<section class="login-brand-panel" aria-label="Workspace overview">
  <div class="brand"><span class="brand-mark" aria-hidden="true">SA</span><span>Slack AI Agent<span class="brand-sub">OPERATIONS STUDIO</span></span></div>
  <div class="login-brand-content">
    <p class="eyebrow">PRIVATE WORKSPACE</p>
    <h1>Operational clarity.<br>Controlled access.</h1>
    <p>Sign in to access workspace summaries and authorized operations. Individual member data stays out of the dashboard.</p>
    <ul class="login-principles">
      <li><span aria-hidden="true">01</span><div><strong>Role-authorized access</strong><small>Owner controls and read-only viewer access</small></div></li>
      <li><span aria-hidden="true">02</span><div><strong>Privacy-first reporting</strong><small>Aggregate counts and status-only evidence</small></div></li>
      <li><span aria-hidden="true">03</span><div><strong>Secure browser session</strong><small>Sign in once, then use your session until expiry</small></div></li>
    </ul>
  </div>
  <p class="login-brand-footer">SLACK AI AGENT &nbsp;·&nbsp; PROTECTED OPERATIONS</p>
</section>
<section class="login-form-panel" aria-labelledby="login-title">
  <div class="login-form-card">
    <span class="login-security-mark" aria-hidden="true">SECURE ACCESS</span>
    <p class="eyebrow">WORKSPACE / AUTHENTICATION</p>
    <h2 id="login-title">Welcome back.</h2>
    <p class="login-intro">Sign in with your assigned dashboard credentials.</p>
    ${message?`<p class="login-error" id="login-feedback" role="alert">${message}</p>`:''}
    <form class="login-form" action="/login" method="post" autocomplete="on">
      <div class="login-field"><label for="login-username">Username</label><input id="login-username" name="username" type="text" value="admin" autocomplete="username" spellcheck="false" autocapitalize="none" maxlength="16" required aria-describedby="login-user-help"><small id="login-user-help">Use admin for owner access or viewer if enabled.</small></div>
      <div class="login-field"><label for="login-password">Dashboard credential</label><input id="login-password" name="password" type="password" autocomplete="current-password" maxlength="4096" required aria-describedby="login-password-help"><small id="login-password-help">Enter your existing dashboard token.</small></div>
      <button class="login-submit" type="submit">Sign in <span aria-hidden="true">→</span></button>
    </form>
    ${passkeyEnabled?'<div class="passkey-login"><p class="muted">Optional owner passkey sign-in</p><button type="button" class="reset" id="passkey-login" disabled>Sign in with passkey</button><p role="status" aria-live="polite" id="passkey-login-status">Use your previously enrolled device passkey; token recovery and viewer sign-in remain available.</p></div>':''}
    <p class="login-existing">Already signed in? <a href="/dashboard">Open dashboard</a>.</p>
    <div class="login-note"><strong>Keep your credential private.</strong><p>Your browser can offer to save it in its password manager. Sign out when using a shared device.</p></div>
  </div>
  <footer class="login-form-footer">Protected by role-based access and server-validated sessions.</footer>
</section>
</main>
</body></html>`;
}
