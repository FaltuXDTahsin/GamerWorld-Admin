// Public, non-secret configuration for the admin dashboard.
//
// Zero-config on GitHub Pages: the owner is derived from the hostname
// (https://<user>.github.io/...), the content repo name is below, and the
// public site URL follows the standard pattern. Overrides for all three are
// available in the in-app Settings view (stored in localStorage).
//
// There are NO secrets in this file - and no secrets belong anywhere in a
// static admin. Authentication uses a GitHub personal access token that the
// user enters at runtime in the browser; it never leaves the browser except
// to api.github.com, and is never written to any file.

(function(){
  function detectOwner(){
    var m = location.hostname.match(/^([a-z0-9-]+)\.github\.io$/i);
    return m ? m[1] : "";
  }

  window.ADMIN_CONFIG = {
    // Repository owner (GitHub username). Auto-detected on github.io;
    // override in Settings or here for local development.
    GITHUB_OWNER: "",

    CONTENT_REPO: "GamerWorld-Content",
    CONTENT_BRANCH: "main",

    // Derived automatically: https://<owner>.github.io/GamerWorld
    PUBLIC_SITE_URL: "",

    // Admin UI override keys (localStorage), managed in Settings view:
    //   gw_admin_settings = { owner, repo, branch, siteUrl }

    // Recommended fine-grained PAT permissions (create at
    // https://github.com/settings/personal-access-tokens/new):
    //   Repository access: only GamerWorld-Content
    //   Contents: Read and write   (image uploads + large-post fallback)
    //   Actions:  Read and write   (trigger the publishing workflows)
    // A classic PAT with the `repo` scope also works.
    MAX_UPLOAD_BYTES: 5 * 1024 * 1024,
    MAX_PAYLOAD_CHARS: 55000 // keep under GitHub's 65,535 dispatch input limit
  };

  window.ADMIN_RUNTIME = {
    detectOwner,
    loadSettings(){
      try { return JSON.parse(localStorage.getItem("gw_admin_settings") || "{}"); }
      catch(e){ return {}; }
    },
    saveSettings(s){ localStorage.setItem("gw_admin_settings", JSON.stringify(s)); },
    // Effective values = settings overrides > config > detection.
    effective(){
      var s = this.loadSettings();
      var owner = (s.owner || window.ADMIN_CONFIG.GITHUB_OWNER || this.detectOwner() || "").trim();
      var repo = (s.repo || window.ADMIN_CONFIG.CONTENT_REPO || "GamerWorld-Content").trim();
      var branch = (s.branch || window.ADMIN_CONFIG.CONTENT_BRANCH || "main").trim();
      var siteUrl = (s.siteUrl || window.ADMIN_CONFIG.PUBLIC_SITE_URL ||
        (owner ? "https://" + owner + ".github.io/GamerWorld" : "")).trim();
      return { owner: owner, repo: repo, branch: branch, siteUrl: siteUrl };
    }
  };
})();
