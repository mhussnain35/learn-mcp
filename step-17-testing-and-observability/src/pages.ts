/**
 * The three pages a person sees while Claude or ChatGPT connects:
 * /login, /select-company and /consent.
 *
 * Better Auth sends the browser here with a signed copy of the OAuth request
 * in the query string (it carries `sig`). Each page posts that signed query
 * back as `oauth_query`, so Better Auth can resume the right authorization,
 * then follows the `url` it answers with. The pages are plain HTML with a
 * little script: no framework and nothing to build.
 */

const STYLE = `
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
  body { max-width: 26rem; margin: 3rem auto; padding: 0 1rem; line-height: 1.5; }
  h1 { font-size: 1.4rem; margin-bottom: .25rem; }
  p.sub { margin-top: 0; opacity: .75; }
  form { display: grid; gap: .75rem; margin-top: 1.25rem; }
  label { display: grid; gap: .25rem; font-size: .9rem; }
  input, select, button { font: inherit; padding: .6rem .7rem; border-radius: .5rem; border: 1px solid #8886; }
  button { cursor: pointer; background: #1f4fd1; color: #fff; border: none; }
  button.secondary { background: transparent; color: inherit; border: 1px solid #8886; }
  .row { display: flex; gap: .5rem; }
  .row > * { flex: 1; }
  .error { color: #c0392b; min-height: 1.2em; font-size: .9rem; }
  .toggle { background: none; border: none; color: #1f4fd1; padding: 0; text-align: left; }
  ul.scopes { padding-left: 1.2rem; }
`;

/** Shared script: pull the signed OAuth query and post JSON to Better Auth. */
const SCRIPT_HELPERS = `
  function signedQuery() {
    const params = new URLSearchParams(location.search);
    if (!params.has("sig")) return "";
    const signed = new Set(params.getAll("ba_param"));
    const out = new URLSearchParams();
    for (const [k, v] of params.entries()) {
      if (k === "sig" || k === "ba_param" || signed.has(k)) out.append(k, v);
    }
    return out.toString();
  }
  async function post(path, body) {
    const res = await fetch("/api/auth" + path, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ ...body, oauth_query: signedQuery() }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || data.error_description || data.error || "Request failed (" + res.status + ")");
    return data;
  }
  function follow(data) {
    if (data && data.url) { location.href = data.url; return true; }
    return false;
  }
  function showError(e) { document.getElementById("error").textContent = e.message || String(e); }
`;

function page(title: string, body: string, script: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Stockroom</title>
<style>${STYLE}</style>
</head>
<body>
${body}
<script>${SCRIPT_HELPERS}${script}</script>
</body>
</html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      // Inline script and style only; no third-party content; never framed.
      "content-security-policy":
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
      "cache-control": "no-store",
    },
  });
}

export function loginPage(): Response {
  return page(
    "Sign in",
    `<h1>Sign in to Stockroom</h1>
<p class="sub" id="mode-text">Sign in to connect your notes.</p>
<form id="form">
  <label id="name-row" hidden>Your name <input name="name" autocomplete="name"></label>
  <label>Email <input name="email" type="email" required autocomplete="email"></label>
  <label>Password <input name="password" type="password" required minlength="8" autocomplete="current-password"></label>
  <button type="submit" id="submit">Sign in</button>
  <button type="button" class="toggle" id="toggle">New here? Create an account</button>
  <div class="error" id="error" role="alert"></div>
</form>`,
    `
  let signUp = false;
  const form = document.getElementById("form");
  document.getElementById("toggle").addEventListener("click", () => {
    signUp = !signUp;
    document.getElementById("name-row").hidden = !signUp;
    form.name.required = signUp;
    form.password.autocomplete = signUp ? "new-password" : "current-password";
    document.getElementById("submit").textContent = signUp ? "Create account" : "Sign in";
    document.getElementById("toggle").textContent = signUp ? "Have an account? Sign in" : "New here? Create an account";
    document.getElementById("mode-text").textContent = signUp ? "Create an account. You get your own company." : "Sign in to connect your notes.";
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    showError("");
    const f = new FormData(form);
    try {
      const data = signUp
        ? await post("/sign-up/email", { name: f.get("name"), email: f.get("email"), password: f.get("password") })
        : await post("/sign-in/email", { email: f.get("email"), password: f.get("password") });
      if (!follow(data)) showError(new Error("Signed in. You can close this tab and go back to your app."));
    } catch (e) { showError(e); }
  });
`,
  );
}

export function selectCompanyPage(): Response {
  return page(
    "Choose a company",
    `<h1>Choose a company</h1>
<p class="sub">You belong to more than one. Pick the one this connection is for.</p>
<form id="form">
  <label>Company <select name="organizationId" id="orgs" required></select></label>
  <button type="submit">Continue</button>
  <div class="error" id="error" role="alert"></div>
</form>`,
    `
  (async () => {
    try {
      const res = await fetch("/api/auth/organization/list", { credentials: "same-origin" });
      const orgs = await res.json();
      const select = document.getElementById("orgs");
      for (const o of orgs) {
        const opt = document.createElement("option");
        opt.value = o.id; opt.textContent = o.name;
        select.append(opt);
      }
    } catch (e) { showError(e); }
  })();
  document.getElementById("form").addEventListener("submit", async (event) => {
    event.preventDefault();
    showError("");
    try {
      const organizationId = new FormData(event.target).get("organizationId");
      const res = await fetch("/api/auth/organization/set-active", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ organizationId }),
      });
      if (!res.ok) throw new Error("Could not select that company");
      follow(await post("/oauth2/continue", { postLogin: true }));
    } catch (e) { showError(e); }
  });
`,
  );
}

export function consentPage(): Response {
  return page(
    "Allow access",
    `<h1>Allow access?</h1>
<p class="sub"><strong id="client"></strong> wants to use your Stockroom notes.</p>
<p>It will be able to:</p>
<ul class="scopes" id="scopes"></ul>
<div class="row">
  <button class="secondary" id="deny">Deny</button>
  <button id="allow">Allow</button>
</div>
<div class="error" id="error" role="alert"></div>`,
    `
  const params = new URLSearchParams(location.search);
  const clientEl = document.getElementById("client");
  clientEl.textContent = "An app";
  // Show the app's registered name (for example "ChatGPT"), not its ID.
  fetch("/api/auth/oauth2/public-client?client_id=" + encodeURIComponent(params.get("client_id") || ""), { credentials: "same-origin" })
    .then((r) => (r.ok ? r.json() : null))
    .then((c) => { if (c && c.client_name) clientEl.textContent = c.client_name; })
    .catch(() => {});
  const labels = {
    openid: "Confirm who you are",
    profile: "See your name",
    email: "See your email address",
    offline_access: "Stay connected until you disconnect it",
  };
  const list = document.getElementById("scopes");
  for (const s of (params.get("scope") || "").split(" ").filter(Boolean)) {
    const li = document.createElement("li");
    li.textContent = labels[s] || s;
    list.append(li);
  }
  async function answer(accept) {
    showError("");
    try { follow(await post("/oauth2/consent", { accept })); } catch (e) { showError(e); }
  }
  document.getElementById("allow").addEventListener("click", () => answer(true));
  document.getElementById("deny").addEventListener("click", () => answer(false));
`,
  );
}

/**
 * /accept-invitation?id=...: the link invite_member hands out. The invitee
 * signs in (or creates an account) here, then accepts through Better Auth's
 * organization plugin, which refuses unless their email matches the
 * invitation and is verified. They then reconnect Claude or ChatGPT and
 * pick the new company.
 */
export function acceptInvitationPage(): Response {
  return page(
    "Accept invitation",
    `<h1>Join a company on Stockroom</h1>
<p class="sub">Sign in with the email address the invitation was sent to, then accept.</p>
<form id="form">
  <label id="name-row" hidden>Your name <input name="name" autocomplete="name"></label>
  <label>Email <input name="email" type="email" required autocomplete="email"></label>
  <label>Password <input name="password" type="password" required minlength="8" autocomplete="current-password"></label>
  <button type="submit" id="submit">Sign in and accept</button>
  <button type="button" class="toggle" id="toggle">New here? Create an account</button>
  <div class="error" id="error" role="alert"></div>
</form>
<p id="done" hidden></p>`,
    `
  const id = new URLSearchParams(location.search).get("id") || "";
  let signUp = false;
  const form = document.getElementById("form");
  document.getElementById("toggle").addEventListener("click", () => {
    signUp = !signUp;
    document.getElementById("name-row").hidden = !signUp;
    form.name.required = signUp;
    document.getElementById("submit").textContent = signUp ? "Create account and accept" : "Sign in and accept";
    document.getElementById("toggle").textContent = signUp ? "Have an account? Sign in" : "New here? Create an account";
  });
  async function call(path, body) {
    const res = await fetch("/api/auth" + path, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "Request failed (" + res.status + ")");
    return data;
  }
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    showError("");
    if (!id) return showError(new Error("This link has no invitation in it. Ask your admin for a new one."));
    const f = new FormData(form);
    try {
      if (signUp) await call("/sign-up/email", { name: f.get("name"), email: f.get("email"), password: f.get("password") });
      else await call("/sign-in/email", { email: f.get("email"), password: f.get("password") });
      await call("/organization/accept-invitation", { invitationId: id });
      form.hidden = true;
      const done = document.getElementById("done");
      done.hidden = false;
      done.textContent = "You've joined the company. In Claude or ChatGPT, disconnect and reconnect Stockroom, then pick the company when asked.";
    } catch (e) { showError(e); }
  });
`,
  );
}
