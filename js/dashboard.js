// Dashboard shell: auth gate, view switching, stats, posts table, categories,
// media library, settings, activity feed.
(function(){
  const $ = (s,r=document)=>r.querySelector(s);
  const $$ = (s,r=document)=>Array.from(r.querySelectorAll(s));
  const { escapeHTML, escapeAttr, toast, fmtBytes, fmtWhen } = GWUtil;

  document.addEventListener("DOMContentLoaded", init);

  async function init(){
    bindGlobalButtons(); // bind once - never inside loaders

    // Auth gate
    let session = null;
    try{
      session = await GWAuth.validateSession();
    }catch(e){
      showLogin(e.message);
      return;
    }
    if(!session){ showLogin(); return; }

    $("#login-screen").hidden = true;
    $("#main-app").hidden = false;

    const u = GWAuth.user();
    $("#user-avatar").src = u.avatar || "";
    $("#user-name").textContent = u.name || u.login;
    $("#user-sub").textContent = "@" + u.login + (session.allowlistFallback ? " · owner access" : "");
    $("#link-site").href = u.siteUrl || "#";
    $("#link-repo").href = "https://github.com/" + u.owner + "/" + u.repo;

    $$(".nav-item").forEach(el=>{
      el.addEventListener("click", ()=> switchView(el.dataset.view));
    });
    $$("[data-goto]").forEach(el=>{
      el.addEventListener("click", ()=> switchView(el.dataset.goto));
    });

    loadDashboard();
  }

  function showLogin(msg){
    $("#main-app").hidden = true;
    $("#login-screen").hidden = false;
    if(msg) $("#login-status").textContent = msg;
    const form = $("#login-form");
    form.addEventListener("submit", async (e)=>{
      e.preventDefault();
      const btn = $("#btn-login");
      const status = $("#login-status");
      btn.disabled = true; btn.textContent = "Checking…";
      status.textContent = "";
      try{
        const s = await GWAuth.login($("#f-token").value, $("#f-remember").checked);
        toast("Welcome, " + (s.name || s.login) + "!", "ok");
        location.reload();
      }catch(err){
        status.textContent = err.message;
        status.className = "auth-status error";
        btn.disabled = false; btn.textContent = "Sign in";
      }
    });
    // Clear stale sessions so Sign out / retry works cleanly.
    GWAuth.clearSession();
  }

  function bindGlobalButtons(){
    $("#btn-logout").addEventListener("click", ()=>{
      GWAuth.clearSession();
      location.reload();
    });
    $("#btn-rebuild").addEventListener("click", async ()=>{
      try{
        await GWApi.dispatchWorkflow("rebuild-index.yml", {});
        toast("Index rebuild queued. See Activity in a moment.", "ok");
      }catch(e){ toast(describeError(e), "error"); }
    });
    $("#btn-sync").addEventListener("click", ()=> loadDashboard().then(()=> toast("Refreshed.", "ok")));
    $("#btn-upload").addEventListener("click", uploadFromMediaView);
    $("#btn-save-settings").addEventListener("click", saveSettings);
    $("#btn-clear-settings").addEventListener("click", ()=>{
      window.ADMIN_RUNTIME.saveSettings({});
      toast("Settings cleared - defaults re-detected.", "ok");
      fillSettings();
    });
    $("#preview-close").addEventListener("click", ()=> $("#preview-modal").hidden = true);
    $("#preview-modal").addEventListener("click", (e)=>{
      if(e.target === $("#preview-modal")) $("#preview-modal").hidden = true;
    });
  }

  function describeError(e){
    return e.message + (e.hint ? " — " + e.hint : "");
  }

  async function switchView(name){
    $$(".nav-item").forEach(el=> el.classList.toggle("active", el.dataset.view === name));
    ["dashboard","posts","editor","categories","media","settings"].forEach(v=>{
      const el = document.getElementById("view-"+v);
      if(el) el.hidden = (v !== name);
    });
    const titles = { dashboard:"Dashboard", posts:"Posts", editor:"Editor", categories:"Categories",
                     media:"Media", settings:"Settings" };
    $("#view-title").textContent = titles[name] || "";
    if(name === "dashboard") loadDashboard();
    if(name === "posts") loadPosts();
    if(name === "categories") loadCategories();
    if(name === "media") loadMedia();
    if(name === "settings") fillSettings();
  }
  window.GWSwitchView = switchView;

  // ---------- dashboard ----------
  async function loadDashboard(){
    try{
      const [index, cats, files, runs] = await Promise.all([
        GWApi.getContentJSON("index.json").catch(()=>({posts:[]})),
        GWApi.getContentJSON("categories.json").catch(()=>({categories:[]})),
        GWApi.listPosts().catch(()=>[]),
        GWApi.listRuns(8).catch(()=>[])
      ]);
      const published = (index.posts||[]).filter(p=>p.status==="published").length;
      const total = files.length;
      $("#stat-pub").textContent = published;
      $("#stat-draft").textContent = Math.max(0, total - published);
      $("#stat-cat").textContent = (cats.categories||[]).length;
      $("#stat-total").textContent = total;

      const act = $("#activity-list");
      if(!runs.length){
        act.innerHTML = '<div class="muted">No recent workflow runs. Publishing activity appears here.</div>';
      } else {
        act.innerHTML = runs.map(r => {
          const icon = r.conclusion === "success" ? "✅" :
                       r.conclusion === "failure" ? "❌" :
                       r.conclusion === "cancelled" ? "🚫" : "⏳";
          const link = "https://github.com/" + GWAuth.user().owner + "/" + GWAuth.user().repo +
            "/actions/runs/" + r.id;
          return '<div class="activity-item"><span class="dot ' +
            (r.conclusion === "failure" ? "bad" : "") + '"></span><div class="txt">' + icon +
            ' <strong>' + escapeHTML(r.name) + '</strong> — ' + escapeHTML(r.head_branch || "main") +
            ' <span class="time">' + fmtWhen(r.created_at) + '</span> <a class="run-link" target="_blank" rel="noopener" href="' +
            escapeAttr(link) + '">open ↗</a></div></div>';
        }).join("");
      }
    }catch(e){
      console.error(e);
      toast("Failed to load dashboard: " + describeError(e), "error");
    }
  }

  // ---------- posts ----------
  let _postsCache = [];

  async function loadPosts(){
    const host = $("#posts-table");
    host.innerHTML = '<div class="muted">Loading posts…</div>';
    try{
      const files = await GWApi.listPosts();
      const capped = files.slice(0, 200);
      const posts = await Promise.all(capped.map(async f=>{
        try{ return await GWApi.getContentJSON(f.path); }
        catch(e){ return { id: f.name.replace(/\.json$/,""), title: "(unreadable: " + f.name + ")", status: "draft", category: "", updatedAt: "" }; }
      }));
      _postsCache = posts.sort((a,b)=> new Date(b.updatedAt||b.publishedAt||0) - new Date(a.updatedAt||a.publishedAt||0));
    }catch(e){
      host.innerHTML = '<div class="muted">Could not list posts: ' + escapeHTML(describeError(e)) + '</div>';
      return;
    }
    $("#posts-search").oninput = applyFilters;
    $("#posts-filter").onchange = applyFilters;
    applyFilters();

    function applyFilters(){
      const q = $("#posts-search").value.toLowerCase();
      const st = $("#posts-filter").value;
      const rows = _postsCache.filter(p=>{
        if(st && p.status !== st) return false;
        if(q && !((p.title||"")+" "+(p.id||"")+" "+(p.tags||[]).join(" ")).toLowerCase().includes(q)) return false;
        return true;
      });
      renderPosts(rows);
    }
  }

  function renderPosts(posts){
    const host = $("#posts-table");
    if(!posts.length){ host.innerHTML = '<div class="muted">No posts match. Create your first post with “+ New post”.</div>'; return; }
    host.innerHTML = `
      <table>
        <thead><tr><th>Title</th><th>Category</th><th>Status</th><th>Updated</th><th></th></tr></thead>
        <tbody>
          ${posts.map(p => `
            <tr>
              <td><a href="#" data-edit="${escapeAttr(p.id)}">${escapeHTML(p.title)}</a></td>
              <td>${escapeHTML(p.categoryName || p.category)}</td>
              <td><span class="status-pill ${p.status==='published'?'published':'draft'}">${escapeHTML(p.status||'draft')}</span></td>
              <td>${fmtWhen(p.updatedAt||p.publishedAt||"")}</td>
              <td class="row-actions">
                <button class="icon-btn" data-edit="${escapeAttr(p.id)}">Edit</button>
                <button class="icon-btn" data-toggle="${escapeAttr(p.id)}" data-status="${p.status==='published'?'draft':'published'}">${p.status==='published'?'Unpublish':'Publish'}</button>
                <button class="icon-btn danger" data-delete="${escapeAttr(p.id)}">Delete</button>
              </td>
            </tr>`).join('')}
        </tbody>
      </table>`;
    host.querySelectorAll("[data-edit]").forEach(b=>{
      b.addEventListener("click", async e=>{
        e.preventDefault();
        await window.GWEditor.load(b.dataset.edit);
        switchView("editor");
      });
    });
    host.querySelectorAll("[data-toggle]").forEach(b=>{
      b.addEventListener("click", async ()=>{
        const to = b.dataset.status;
        if(!confirm((to === "published" ? "Publish" : "Unpublish") + ' "' + b.dataset.toggle + '"?')) return;
        try{
          await GWApi.setPostStatus(b.dataset.toggle, to);
          toast((to === "published" ? "Publish" : "Unpublish") + " queued. The site updates within ~10 minutes.", "ok");
          setTimeout(loadPosts, 2000);
        }catch(e){ toast(describeError(e), "error"); }
      });
    });
    host.querySelectorAll("[data-delete]").forEach(b=>{
      b.addEventListener("click", async ()=>{
        const id = b.dataset.delete;
        if(!confirm('Delete post "' + id + '"?\n\nThe post will be removed from the public site. This cannot be undone.')) return;
        if(!confirm("Really delete? Confirm again to proceed.")) return;
        try{
          await GWApi.deletePost(id);
          toast("Deletion queued. The post will disappear shortly.", "ok");
          setTimeout(loadPosts, 2000);
        }catch(e){ toast(describeError(e), "error"); }
      });
    });
  }

  // ---------- categories ----------
  async function loadCategories(){
    try{
      const cats = await GWApi.getContentJSON("categories.json");
      const host = $("#cat-list-admin");
      host.innerHTML = (cats.categories||[]).map(c => `
        <div class="cat-row">
          <strong>${escapeHTML(c.name)}</strong>
          <small>slug: <code>${escapeHTML(c.slug)}</code></small>
          <div class="muted" style="margin-top:4px">${escapeHTML(c.description||"")}</div>
        </div>`).join("") || '<div class="muted">No categories.</div>';
    }catch(e){
      $("#cat-list-admin").innerHTML = '<div class="muted">Could not load categories: ' + escapeHTML(describeError(e)) + '</div>';
    }
  }

  // ---------- media ----------
  async function loadMedia(){
    try{
      const list = await GWApi.getContentJSON("images/manifest.json").catch(()=>({images:[]}));
      const host = $("#media-grid");
      const base = "https://raw.githubusercontent.com/" + GWAuth.user().owner + "/" + GWAuth.user().repo +
        "/" + GWAuth.user().branch + "/";
      const items = (list.images||[]);
      if(!items.length){
        host.innerHTML = '<div class="muted">No images yet. Upload with the button above.</div>';
        return;
      }
      host.innerHTML = items.map(im => `
        <figure class="media-item" data-path="${escapeAttr(im.path)}">
          <img src="${escapeAttr(base + im.path)}" alt="${escapeAttr(im.alt||"")}" loading="lazy">
          <figcaption title="${escapeAttr(im.path)}">${escapeHTML(im.path.replace("images/",""))} · ${fmtBytes(im.bytes)}</figcaption>
          <button class="icon-btn danger media-delete" data-path="${escapeAttr(im.path)}" title="Delete image">✕</button>
        </figure>`).join("");
      host.querySelectorAll(".media-delete").forEach(b=>{
        b.addEventListener("click", async ()=>{
          const p = b.dataset.path;
          if(!confirm("Delete " + p + " from the content repository? Posts using it will show a placeholder.")) return;
          try{
            await GWApi.deleteImage(p);
            toast("Image deleted.", "ok");
            loadMedia();
          }catch(e){ toast(describeError(e), "error"); }
        });
      });
    }catch(e){
      $("#media-grid").innerHTML = '<div class="muted">Media list unavailable: ' + escapeHTML(describeError(e)) + '</div>';
    }
  }

  async function uploadFromMediaView(){
    const input = $("#media-file");
    const file = input.files && input.files[0];
    if(!file){ toast("Choose an image file first.", "error"); return; }
    const alt = $("#media-alt").value.trim();
    const btn = $("#btn-upload");
    btn.disabled = true; btn.textContent = "Uploading…";
    try{
      const res = await GWApi.uploadImage(file, alt);
      toast("Uploaded " + res.filename + " (" + GWUtil.fmtBytes(res.bytes) + "). Manifest registration queued.", "ok");
      input.value = "";
      setTimeout(loadMedia, 2500);
    }catch(e){
      toast(describeError(e), "error");
    }finally{
      btn.disabled = false; btn.textContent = "Upload image";
    }
  }

  // ---------- settings ----------
  function fillSettings(){
    const eff = window.ADMIN_RUNTIME.effective();
    $("#s-owner").value = eff.owner;
    $("#s-repo").value = eff.repo;
    $("#s-branch").value = eff.branch;
    $("#s-site-url").value = eff.siteUrl;
    $("#s-detected").textContent = "Auto-detected owner: " +
      (window.ADMIN_RUNTIME.detectOwner() || "(none - local preview)") +
      ". Overrides are stored only in this browser (localStorage).";
  }

  function saveSettings(){
    const s = {
      owner: $("#s-owner").value.trim(),
      repo: $("#s-repo").value.trim() || "GamerWorld-Content",
      branch: $("#s-branch").value.trim() || "main",
      siteUrl: $("#s-site-url").value.trim()
    };
    if(!s.owner){ toast("Owner is required.", "error"); return; }
    window.ADMIN_RUNTIME.saveSettings(s);
    toast("Settings saved in this browser. Reload to apply everywhere.", "ok");
    fillSettings();
  }
})();
