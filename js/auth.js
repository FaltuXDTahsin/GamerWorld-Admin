// GitHub authentication for the admin dashboard.
//
// SECURITY MODEL (honest version, no fake login):
// - GitHub Pages is static hosting, so the browser cannot securely hold an
//   OAuth client_secret and cannot complete an OAuth token exchange without
//   one (GitHub's token endpoint does not allow browser CORS exchanges).
// - Therefore the only credential that works here is the user's own GitHub
//   personal access token (PAT), entered at RUNTIME in their own browser.
// - The token is kept in sessionStorage (or localStorage if the user opts in),
//   sent ONLY to api.github.com, and never stored in any file or repo.
// - The REAL authorization boundary is GitHub itself: only accounts with
//   `actions: write` on the content repository can trigger the publishing
//   workflows. admins.json adds a second, server-side check inside every
//   workflow (see GamerWorld-Content/.github/scripts/guard.js).
// - The admins.json check below is a convenience gate for the UI, not the
//   security boundary. It is fetched fresh on every login.
//
// Recommended token: a fine-grained PAT scoped to ONLY the GamerWorld-Content
// repository with Contents: Read/Write and Actions: Read/Write.

(function(){
  const CFG = window.ADMIN_CONFIG;
  const RT = window.ADMIN_RUNTIME;
  const KEY = "gw_admin_session";

  function getSession(){
    try{ const s = JSON.parse(sessionStorage.getItem(KEY) || localStorage.getItem(KEY) || "null");
      return s && s.token ? s : null; }catch(e){ return null; }
  }
  function setSession(s, remember){
    const raw = JSON.stringify(s);
    if(remember){ localStorage.setItem(KEY, raw); sessionStorage.setItem(KEY, raw); }
    else { sessionStorage.setItem(KEY, raw); localStorage.removeItem(KEY); }
  }
  function clearSession(){
    sessionStorage.removeItem(KEY);
    localStorage.removeItem(KEY);
  }

  function authHeaders(token){
    return {
      "Accept": "application/vnd.github+json",
      "Authorization": "Bearer " + token,
      "X-GitHub-Api-Version": "2022-11-28"
    };
  }

  async function ghUser(token){
    const res = await fetch("https://api.github.com/user", { headers: authHeaders(token) });
    if(res.status === 401) throw new Error("Invalid or expired token (GitHub returned 401).");
    if(res.status === 403) throw new Error("GitHub rate limit or forbidden resource (403). Try again later.");
    if(!res.ok) throw new Error("GitHub /user failed (HTTP " + res.status + ").");
    return res.json();
  }

  async function fetchAdminsList(eff, token){
    // Fresh read via the Contents API (works for public AND private repos,
    // and bypasses the raw.githubusercontent CDN cache).
    const url = "https://api.github.com/repos/" + encodeURIComponent(eff.owner) + "/" +
      encodeURIComponent(eff.repo) + "/contents/admins.json?ref=" + encodeURIComponent(eff.branch);
    try{
      const res = await fetch(url, { headers: authHeaders(token), cache: "no-store" });
      if(res.status === 404) return null; // file missing -> unconfigured
      if(!res.ok) return null;
      const j = await res.json();
      const text = j.content ? atob(j.content.replace(/\n/g,"")) : "";
      const parsed = JSON.parse(text);
      return (parsed.admins || []).map(a => String(a).trim().toLowerCase()).filter(Boolean);
    }catch(e){
      console.warn("admins.json could not be fetched:", e);
      return null;
    }
  }

  const PLACEHOLDER_RE = /replace|your[-_]?username|example|<|>/i;
  function allowlistConfigured(list){
    return !!(list && list.length && list.every(a => !PLACEHOLDER_RE.test(a)));
  }

  // Full login: verify token, identity, repo access and allowlist.
  async function login(rawToken, remember){
    const token = String(rawToken || "").trim();
    if(!token) throw new Error("Enter your GitHub personal access token.");

    const eff = RT.effective();
    if(!eff.owner) throw new Error("Cannot detect the repository owner. Set it in Settings first (gear icon) or deploy the admin on github.io.");

    const user = await ghUser(token);

    // Repo must exist and be reachable with this token.
    const repoRes = await fetch("https://api.github.com/repos/" + encodeURIComponent(eff.owner) +
      "/" + encodeURIComponent(eff.repo), { headers: authHeaders(token) });
    if(repoRes.status === 404){
      throw new Error("Repository " + eff.owner + "/" + eff.repo + " not found. Check Settings (owner/repo) and that the token can access it.");
    }
    if(repoRes.status === 403){
      throw new Error("The token cannot access " + eff.owner + "/" + eff.repo +
        " (403). Make sure it includes that repository.");
    }
    if(!repoRes.ok){
      throw new Error("Could not read repository info (HTTP " + repoRes.status + ").");
    }
    const repo = await repoRes.json();

    // Convenience allowlist gate (not the security boundary).
    const list = await fetchAdminsList(eff, token);
    const loginLc = String(user.login).toLowerCase();
    const ownerLc = String(eff.owner).toLowerCase();
    if(allowlistConfigured(list)){
      if(!list.includes(loginLc)){
        throw new Error("@" + user.login + " is not listed in admins.json - access denied.");
      }
    } else if(loginLc !== ownerLc){
      throw new Error("admins.json is not configured, so only the repository owner (@" +
        eff.owner + ") may use the admin. @" + user.login + " is not the owner.");
    }

    const session = {
      token,
      login: user.login,
      name: user.name || user.login,
      avatar: user.avatar_url,
      owner: eff.owner,
      repo: eff.repo,
      branch: eff.branch,
      siteUrl: eff.siteUrl,
      allowlistFallback: !allowlistConfigured(list),
      obtainedAt: Date.now()
    };
    setSession(session, !!remember);
    return session;
  }

  // Session expired? Cheap re-validation (called on app start).
  async function validateSession(){
    const s = getSession();
    if(!s) return null;
    try{
      const user = await ghUser(s.token);
      if(String(user.login).toLowerCase() !== String(s.login).toLowerCase()){
        clearSession(); return null;
      }
      return s;
    }catch(e){
      clearSession();
      throw e;
    }
  }

  window.GWAuth = {
    getSession, clearSession, login, validateSession,
    token(){ const s = getSession(); return s ? s.token : null; },
    user(){ const s = getSession(); return s ? { login:s.login, name:s.name, avatar:s.avatar,
      owner:s.owner, repo:s.repo, branch:s.branch, siteUrl:s.siteUrl } : null; }
  };
})();
