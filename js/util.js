// Small shared helpers for the admin dashboard.
(function(){
  function escapeHTML(s){
    return String(s==null?"":s).replace(/[&<>"']/g, c=>({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));
  }
  function escapeAttr(s){ return escapeHTML(s); }

  function toast(msg, kind){
    const t = document.getElementById("toast");
    if(!t) return;
    t.textContent = msg;
    t.className = "toast " + (kind || "");
    t.hidden = false;
    clearTimeout(t._h);
    t._h = setTimeout(()=>{ t.hidden = true; }, 4000);
  }
  window.GWToast = toast;

  function slugify(s){
    return String(s||"").toLowerCase().trim()
      .replace(/[^a-z0-9\s-]/g,"").replace(/\s+/g,"-").replace(/-+/g,"-").replace(/^-|-$/g,"");
  }

  function fmtBytes(n){
    if(!Number.isFinite(n)) return "";
    if(n < 1024) return n + " B";
    if(n < 1024*1024) return (n/1024).toFixed(1) + " KB";
    return (n/1024/1024).toFixed(2) + " MB";
  }

  function fmtWhen(iso){
    try{ return new Date(iso).toLocaleString(); }catch(e){ return String(iso||""); }
  }

  // Deterministic ID for uniqueness suffixes (time + random).
  function uniqueSuffix(){
    return Date.now().toString(36).slice(-5) + Math.random().toString(36).slice(2,5);
  }

  window.GWUtil = { escapeHTML, escapeAttr, toast, slugify, fmtBytes, fmtWhen, uniqueSuffix };
})();
