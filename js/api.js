// GitHub API layer for the admin dashboard.
//
// Reads:   GitHub Contents API (fresh, works for private repos, bypasses CDN).
// Writes:  workflow_dispatch (normal path) + Contents API commits for images
//          and oversized posts (workflow inputs cap at 65,535 characters).
// Deletes: workflow_dispatch for posts; Contents API for images.
(function(){
  const CFG = window.ADMIN_CONFIG;
  const RT = window.ADMIN_RUNTIME;
  const API = "https://api.github.com";

  function sess(){ return window.GWAuth.getSession(); }
  function repoBase(){
    const s = sess();
    if(!s) throw new Error("Not signed in.");
    return { owner: s.owner, repo: s.repo, branch: s.branch || "main" };
  }

  class ApiError extends Error {
    constructor(status, message, hint){
      super(message);
      this.status = status;
      this.hint = hint || "";
    }
  }

  async function ghFetch(url, opts){
    const s = sess();
    if(!s) throw new ApiError(0, "Not signed in.");
    const res = await fetch(url, Object.assign({}, opts, {
      headers: Object.assign({
        "Accept": "application/vnd.github+json",
        "Authorization": "Bearer " + s.token,
        "X-GitHub-Api-Version": "2022-11-28"
      }, (opts && opts.headers) || {})
    }));
    return res;
  }

  async function ghJSON(url, opts){
    const res = await ghFetch(url, opts);
    if(!res.ok){
      let msg = "GitHub API error (HTTP " + res.status + ")";
      try{ const j = await res.json(); if(j && j.message) msg = j.message; }catch(e){}
      const hints = {
        401: "The token was rejected. Sign in again with a fresh token.",
        403: "The token lacks permission for this action. A fine-grained PAT needs Contents: Read/write AND Actions: Read/write on the content repo.",
        404: "Not found. Check the owner/repo settings and branch name.",
        422: "GitHub rejected the request - check input sizes and values."
      };
      throw new ApiError(res.status, msg, hints[res.status] || "");
    }
    return res.json();
  }

  // ---------- reads ----------
  async function getContentJSON(path){
    const { owner, repo, branch } = repoBase();
    const url = API + "/repos/" + encodeURIComponent(owner) + "/" + encodeURIComponent(repo) +
      "/contents/" + path.split("/").map(encodeURIComponent).join("/") + "?ref=" + encodeURIComponent(branch);
    const res = await ghFetch(url, { headers: { "Accept": "application/vnd.github.raw+json" }, cache: "no-store" });
    if(!res.ok) throw new ApiError(res.status, "Failed to read " + path + " (HTTP " + res.status + ")");
    const text = await res.text();
    try{ return JSON.parse(text); }
    catch(e){ throw new ApiError(0, path + " is not valid JSON: " + e.message); }
  }

  async function getContentMeta(path){
    const { owner, repo, branch } = repoBase();
    const url = API + "/repos/" + encodeURIComponent(owner) + "/" + encodeURIComponent(repo) +
      "/contents/" + path.split("/").map(encodeURIComponent).join("/") + "?ref=" + encodeURIComponent(branch);
    return ghJSON(url);
  }

  async function listPosts(){
    const { owner, repo, branch } = repoBase();
    const url = API + "/repos/" + encodeURIComponent(owner) + "/" + encodeURIComponent(repo) +
      "/contents/posts?ref=" + encodeURIComponent(branch);
    const j = await ghJSON(url);
    if(!Array.isArray(j)) return [];
    return j.filter(f => f.type === "file" && f.name.endsWith(".json"))
            .map(f => ({ name: f.name, path: f.path, sha: f.sha, size: f.size }));
  }

  // ---------- writes (Contents API commits) ----------
  function b64FromBytes(bytes){
    let binary = "";
    const chunk = 0x8000;
    for(let i = 0; i < bytes.length; i += chunk){
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  async function putFile(path, contentBytes, message, expectedSha){
    const { owner, repo, branch } = repoBase();
    const url = API + "/repos/" + encodeURIComponent(owner) + "/" + encodeURIComponent(repo) +
      "/contents/" + path.split("/").map(encodeURIComponent).join("/");
    const body = {
      message,
      content: b64FromBytes(contentBytes),
      branch
    };
    if(expectedSha) body.sha = expectedSha;
    return ghJSON(url, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  }

  async function putTextFile(path, text, message, expectedSha){
    return putFile(path, new TextEncoder().encode(text), message, expectedSha);
  }

  async function deleteFile(path, sha, message){
    const { owner, repo, branch } = repoBase();
    const url = API + "/repos/" + encodeURIComponent(owner) + "/" + encodeURIComponent(repo) +
      "/contents/" + path.split("/").map(encodeURIComponent).join("/");
    return ghJSON(url, { method: "DELETE", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, sha, branch }) });
  }

  // ---------- workflow dispatch ----------
  async function dispatchWorkflow(workflowFile, inputs){
    const { owner, repo, branch } = repoBase();
    const url = API + "/repos/" + encodeURIComponent(owner) + "/" + encodeURIComponent(repo) +
      "/actions/workflows/" + encodeURIComponent(workflowFile) + "/dispatches";
    const res = await ghFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ref: branch, inputs: inputs || {} })
    });
    if(res.status === 204) return true;
    let msg = "Dispatch failed (HTTP " + res.status + ")";
    try{ const j = await res.json(); if(j && j.message) msg = j.message; }catch(e){}
    const hints = {
      401: "Token rejected - sign in again.",
      403: "The token needs Actions: Read and write on " + owner + "/" + repo + " to trigger workflows.",
      404: "Workflow " + workflowFile + " not found on branch " + branch + ". Check that it exists and is enabled (Actions tab).",
      422: "GitHub rejected the dispatch - inputs may exceed limits or be invalid."
    };
    throw new ApiError(res.status, msg, hints[res.status] || "");
  }

  async function listRuns(limit){
    const { owner, repo } = repoBase();
    const j = await ghJSON(API + "/repos/" + encodeURIComponent(owner) + "/" +
      encodeURIComponent(repo) + "/actions/runs?per_page=" + (limit || 10));
    return j.workflow_runs || [];
  }

  // ---------- high-level operations ----------

  // Save a post. Normal path: workflow_dispatch with a compact payload.
  // Large posts (> CFG.MAX_PAYLOAD_CHARS): direct Contents API commit + rebuild dispatch.
  async function savePost(post, mode){
    const payload = {
      id: post.id,
      title: post.title,
      excerpt: post.excerpt || "",
      content: post.content || "",
      status: post.status === "published" ? "published" : "draft",
      featured: !!post.featured,
      category: post.category,
      tags: post.tags || [],
      thumbnail: post.thumbnail || "",
      seo: post.seo || { title: "", description: "", keywords: [] }
    };
    const serialized = JSON.stringify(payload);
    if(serialized.length <= CFG.MAX_PAYLOAD_CHARS){
      await dispatchWorkflow(mode === "update" ? "update-post.yml" : "create-post.yml", { payload: serialized });
      return { mode: "workflow" };
    }
    // Fallback: commit the full post file directly, then rebuild indexes.
    const fullPost = Object.assign({}, payload, {
      author: post.author || sess().login,
      publishedAt: post.publishedAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });
    const path = "posts/" + fullPost.id + ".json";
    let sha = null;
    try{ const meta = await getContentMeta(path); sha = meta.sha; }catch(e){ /* new file */ }
    if(mode === "update" && !sha){
      throw new ApiError(404, "Cannot update: post " + fullPost.id + " does not exist.", "");
    }
    if(mode === "create" && sha){
      throw new ApiError(409, "Duplicate post: " + fullPost.id + " already exists. Use Update instead.");
    }
    await putTextFile(path, JSON.stringify(fullPost, null, 2) + "\n",
      (mode === "update" ? "content: update post " : "content: create post ") + fullPost.id + " (direct commit, oversized payload)", sha);
    await dispatchWorkflow("rebuild-index.yml", {});
    return { mode: "direct" };
  }

  async function setPostStatus(id, status){
    return dispatchWorkflow("update-post-status.yml", { id, status });
  }

  async function deletePost(id){
    return dispatchWorkflow("delete-post.yml", { id });
  }

  // Validate + upload an image via the Contents API, then register it in the
  // manifest via upload-image.yml (tiny inputs - no Base64 in workflow inputs).
  const IMAGE_TYPES = {
    "image/jpeg": [".jpg", ".jpeg"],
    "image/png": [".png"],
    "image/gif": [".gif"],
    "image/webp": [".webp"]
  };

  async function readMagic(bytes){
    if(bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
    if(bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
       bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return "image/png";
    if(bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return "image/gif";
    if(bytes.length >= 12 && String.fromCharCode(...bytes.slice(0,4)) === "RIFF" &&
       String.fromCharCode(...bytes.slice(8,12)) === "WEBP") return "image/webp";
    return null;
  }

  async function uploadImage(file, alt){
    // Client-side validation mirrors .github/scripts/validate-image.js.
    if(!file || !file.name) throw new ApiError(0, "No file selected.");
    const lower = file.name.toLowerCase();
    const ext = lower.slice(lower.lastIndexOf("."));
    const bytes = new Uint8Array(await file.arrayBuffer());
    const realMime = await readMagic(bytes);
    if(!realMime) throw new ApiError(0, "Not a supported image (jpg, png, gif, webp only).");
    const okExts = IMAGE_TYPES[realMime].includes(ext) || (realMime === "image/jpeg" && ext === ".jpeg" && lower.endsWith(".jpeg"));
    if(!IMAGE_TYPES[realMime].includes(ext)){
      throw new ApiError(0, "Extension " + ext + " does not match the actual image type (" + realMime + ").");
    }
    if(bytes.length > CFG.MAX_UPLOAD_BYTES){
      throw new ApiError(0, "Image is " + GWUtil.fmtBytes(bytes.length) + " - the limit is 5 MB. Compress it first.");
    }
    // Unique, traversal-safe filename.
    const base = GWUtil.slugify(lower.slice(0, lower.lastIndexOf(".")).slice(0, 60)) || "image";
    const filename = base + "-" + GWUtil.uniqueSuffix() + ext;
    if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(filename) || filename.includes("..")){
      throw new ApiError(0, "Generated filename is not safe: " + filename);
    }
    const path = "images/" + filename;
    await putFile(path, bytes, "media: add image " + filename, null);
    await dispatchWorkflow("upload-image.yml", { filename, alt: String(alt || "").slice(0, 200) });
    return { path, filename, bytes: bytes.length, mime: realMime };
  }

  async function deleteImage(path){
    const meta = await getContentMeta(path);
    await deleteFile(path, meta.sha, "media: delete image " + path);
    // Remove from manifest directly (small file, safe to commit from UI).
    try{
      const manifest = await getContentJSON("images/manifest.json");
      const before = (manifest.images || []).length;
      manifest.images = (manifest.images || []).filter(x => x.path !== path);
      if(manifest.images.length !== before){
        const manifestPath = "images/manifest.json";
        const manifestMeta = await getContentMeta(manifestPath);
        await putTextFile(manifestPath, JSON.stringify({ version: 2, images: manifest.images }, null, 2) + "\n",
          "media: remove " + path + " from manifest", manifestMeta.sha);
      }
    }catch(e){ console.warn("Manifest update after delete failed:", e); }
  }

  window.GWApi = {
    ApiError, getContentJSON, getContentMeta, listPosts,
    putFile, putTextFile, deleteFile,
    dispatchWorkflow, listRuns,
    savePost, setPostStatus, deletePost, uploadImage, deleteImage
  };
})();
