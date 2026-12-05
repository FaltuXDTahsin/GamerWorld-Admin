// Post editor: create / edit / preview with client validation and the
// large-payload fallback (direct commit + rebuild dispatch).
(function(){
  const { escapeHTML, escapeAttr, toast, slugify } = GWUtil;
  const CFG = window.ADMIN_CONFIG;

  document.addEventListener("DOMContentLoaded", ()=>{
    const form = document.getElementById("post-form");
    if(!form) return;

    const titleEl = $("#f-title");
    const slugEl = $("#f-slug");
    let slugDirty = false;

    // Auto-slug from title until the user edits the slug field.
    titleEl.addEventListener("input", ()=>{
      if(!slugDirty) slugEl.value = slugify(titleEl.value).slice(0, 80);
    });
    slugEl.addEventListener("input", ()=>{ slugDirty = true; });

    // Load categories first, then honor ?edit=<id> (order matters: the
    // category <select> must have its options before post load sets a value).
    (async ()=>{
      try{
        const cats = await GWApi.getContentJSON("categories.json");
        const sel = document.getElementById("f-category");
        sel.innerHTML = '<option value="">— choose a category —</option>' + (cats.categories||[])
          .map(c=>`<option value="${escapeAttr(c.slug)}">${escapeHTML(c.name)}</option>`).join("");
        const params = new URLSearchParams(location.search);
        const editId = params.get("edit");
        if(editId) await load(editId);
      }catch(e){
        toast("Could not load categories: " + (e.message||e), "error");
      }
    })();

    // Toolbar inserts
    document.querySelectorAll(".editor-toolbar button").forEach(b=>{
      b.addEventListener("click", ()=> insertSnippet(b.dataset.cmd));
    });

    // Thumbnail preview
    document.getElementById("f-thumb-file").addEventListener("change", e=>{
      const f = e.target.files[0];
      const host = document.getElementById("thumb-preview");
      if(!f){ host.innerHTML = '<span class="muted">No file selected</span>'; return; }
      if(f.size > CFG.MAX_UPLOAD_BYTES){
        toast("Image is " + GWUtil.fmtBytes(f.size) + " - limit is 5 MB.", "error");
        e.target.value = "";
        return;
      }
      const r = new FileReader();
      r.onload = ()=>{ host.innerHTML = `<img src="${r.result}" alt="">`; };
      r.readAsDataURL(f);
    });

    // Content size indicator
    const contentEl = document.getElementById("f-content");
    const sizeEl = document.getElementById("f-content-size");
    contentEl.addEventListener("input", ()=>{
      const n = new Blob([JSON.stringify(currentPayload(true))]).size;
      sizeEl.textContent = "payload ≈ " + n.toLocaleString() + " characters" +
        (n > CFG.MAX_PAYLOAD_CHARS ? " — will publish via direct commit + index rebuild (slower but reliable)" : " — within workflow dispatch limit");
    });

    // Preview
    document.getElementById("btn-preview").addEventListener("click", showPreview);

    // Save
    form.addEventListener("submit", async e=>{
      e.preventDefault();
      await savePost();
    });
  });

  const $ = s=>document.querySelector(s);

  async function load(id){
    try{
      const post = await GWApi.getContentJSON("posts/" + encodeURIComponent(id) + ".json");
      $("#f-id").value = post.id || "";
      $("#f-title").value = post.title || "";
      $("#f-slug").value = post.id || "";
      $("#f-slug").disabled = true; // id is immutable after creation
      $("#f-excerpt").value = post.excerpt || "";
      $("#f-content").value = post.content || "";
      $("#f-status").value = post.status || "draft";
      $("#f-featured").checked = !!post.featured;
      if(post.category) $("#f-category").value = post.category;
      $("#f-tags").value = (post.tags||[]).join(", ");
      const seo = post.seo || {};
      $("#f-seo-title").value = seo.title || "";
      $("#f-seo-desc").value = seo.description || "";
      $("#f-seo-kw").value = (seo.keywords||[]).join(", ");
      if(post.thumbnail){
        const base = "https://raw.githubusercontent.com/" + GWAuth.user().owner + "/" +
          GWAuth.user().repo + "/" + GWAuth.user().branch + "/";
        $("#thumb-preview").innerHTML = `<img src="${escapeAttr(base + post.thumbnail)}" alt="">`;
        $("#f-thumb-file").dataset.existing = post.thumbnail;
        $("#f-thumb-existing-label").textContent = "Current: " + post.thumbnail;
      }
      $("#editor-mode").textContent = "Editing: " + (post.title || id);
      $("#btn-save").textContent = "Update post";
      window._gw_loaded_publishedAt = post.publishedAt || "";
      toast("Loaded post: " + (post.title || id), "ok");
    }catch(e){
      toast("Failed to load post: " + (e.message||e) + (e.hint ? " — " + e.hint : ""), "error");
    }
  }
  window.GWEditor = { load };

  function currentPayload(silent){
    const editing = !!$("#f-id").value;
    const slug = slugify($("#f-slug").value || $("#f-title").value);
    const tags = $("#f-tags").value.split(",").map(s=>s.trim().replace(/^#+/,"")).filter(Boolean).slice(0,20);
    return {
      id: slug,
      title: $("#f-title").value.trim(),
      excerpt: $("#f-excerpt").value.trim(),
      content: $("#f-content").value,
      status: $("#f-status").value === "published" ? "published" : "draft",
      featured: $("#f-featured").checked,
      category: $("#f-category").value,
      tags,
      thumbnail: $("#f-thumb-file").dataset.existing || "",
      seo: {
        title: $("#f-seo-title").value.trim(),
        description: $("#f-seo-desc").value.trim(),
        keywords: $("#f-seo-kw").value.split(",").map(s=>s.trim()).filter(Boolean).slice(0,20)
      },
      // keep original publish date when updating
      publishedAt: editing ? (window._gw_loaded_publishedAt || undefined) : undefined
    };
  }

  async function savePost(){
    const editing = !!$("#f-id").value;
    const p = currentPayload();

    // Client-side validation (workflows re-validate server-side).
    if(!p.title){ toast("Title is required.", "error"); $("#f-title").focus(); return; }
    if(!p.id){ toast("Could not derive a slug - set one manually.", "error"); $("#f-slug").focus(); return; }
    if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(p.id)){
      toast("Slug may only contain lowercase letters, numbers and single dashes.", "error");
      $("#f-slug").focus(); return;
    }
    if(!p.category){ toast("Choose a category.", "error"); $("#f-category").focus(); return; }
    if(!p.content.trim()){ toast("Content is empty.", "error"); $("#f-content").focus(); return; }
    if(p.title.length > 140){ toast("Title is too long (max 140).", "error"); return; }

    const btn = $("#btn-save");
    btn.disabled = true; btn.textContent = "Publishing…";
    try{
      // 1) Thumbnail: direct Contents API upload + manifest registration.
      const fileInput = $("#f-thumb-file");
      if(fileInput.files && fileInput.files[0]){
        toast("Uploading thumbnail…", "ok");
        const up = await GWApi.uploadImage(fileInput.files[0], p.title);
        p.thumbnail = up.path;
        fileInput.dataset.existing = up.path;
        toast("Thumbnail uploaded: " + up.filename, "ok");
      }

      // 2) Post content: workflow dispatch, or direct commit when oversized.
      const res = await GWApi.savePost(p, editing ? "update" : "create");
      if(res.mode === "workflow"){
        toast("Queued! GitHub Actions is publishing - the site updates within ~10 minutes.", "ok");
      } else {
        toast("Post committed directly (payload was large) and index rebuild queued.", "ok");
      }
      if(!editing){
        $("#f-id").value = p.id;
        $("#f-slug").value = p.id;
        $("#f-slug").disabled = true;
        $("#editor-mode").textContent = "Editing: " + p.title;
        $("#btn-save").textContent = "Update post";
        history.replaceState(null, "", location.pathname + "?edit=" + encodeURIComponent(p.id));
      }
      // remember publish date for future updates
      window._gw_loaded_publishedAt = p.publishedAt || new Date().toISOString();
    }catch(e){
      toast("Save failed: " + (e.message||e) + (e.hint ? " — " + e.hint : ""), "error");
    }finally{
      btn.disabled = false; btn.textContent = $("#f-id").value ? "Update post" : "Save";
    }
  }

  function showPreview(){
    const modal = $("#preview-modal");
    const body = $("#preview-body");
    const p = currentPayload(true);
    body.innerHTML = `
      <h1 style="font-size:1.8rem">${escapeHTML(p.title || "Untitled")}</h1>
      <p class="muted">${escapeHTML(p.excerpt || "")}</p>
      <hr>
      <div class="post-content-preview">${safePreview(p.content)}</div>
    `;
    modal.hidden = false;
  }

  // Preview uses the same allow-list sanitizer as the public site.
  function safePreview(html){
    const allowed = ['p','h1','h2','h3','h4','h5','h6','ul','ol','li','a','img','strong','em','u','s',
                     'blockquote','pre','code','br','hr','span','table','thead','tbody','tr','th','td','figure','figcaption'];
    const tmp = document.createElement("div");
    tmp.innerHTML = String(html||"");
    tmp.querySelectorAll("script,style,iframe,object,embed,form").forEach(el=>el.remove());
    tmp.querySelectorAll("*").forEach(el=>{
      if(!allowed.includes(el.tagName.toLowerCase())){ el.replaceWith(...el.childNodes); return; }
      [...el.attributes].forEach(a=>{
        const n = a.name.toLowerCase();
        if(n.startsWith("on") || n === "srcdoc" || ((n === "href" || n === "src") && !/^(https?:|\/|#|mailto:)/i.test(a.value))){
          el.removeAttribute(a.name);
        }
      });
      if(el.tagName === "A") el.setAttribute("rel","noopener");
    });
    return tmp.innerHTML;
  }

  function insertSnippet(cmd){
    const ta = document.getElementById("f-content");
    const start = ta.selectionStart, end = ta.selectionEnd;
    const sel = ta.value.substring(start, end);
    const map = {
      h2: ["<h2>", "</h2>"],
      h3: ["<h3>", "</h3>"],
      p:  ["<p>", "</p>"],
      b:  ["<strong>", "</strong>"],
      i:  ["<em>", "</em>"],
      a:  ['<a href="https://">', "</a>"],
      img:['<img src="https://…" alt="">', ""],
      ul: ["<ul>\n  <li>", "</li>\n</ul>"],
      quote:["<blockquote>", "</blockquote>"],
      code:["<code>", "</code>"]
    };
    const [open, close] = map[cmd] || ["",""];
    const insert = open + (sel || "text") + close;
    ta.setRangeText(insert, start, end, "end");
    ta.focus();
  }
})();
