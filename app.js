(function () {
  "use strict";

  var CFG = window.KRISZ_CONFIG || {};
  // Az alkalom adatlapján kipipálható programelemek (ugyanez a lista van az adatlap sablonjában is)
  var PROGRAMELEMEK = ["Dicsőítés", "Igehirdetés", "Bizonyságtétel", "Szeretetvendégség", "Előadás", "Workshop", "Játék", "Sport", "Túra", "Evangelizáció"];
  var sb = null;
  if (CFG.supabaseUrl && CFG.supabaseKey && window.supabase && window.supabase.createClient) {
    sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, {
      auth: { persistSession: true, detectSessionInUrl: true, flowType: "implicit" }
    });
  }

  var ORGS = { "KRISZ": "krisz", "Tiszahát KA": "tiszahat", "TiBorKa": "tiborka", "Beregi KA": "beregi", "Mérce KA": "merce", "Tóháti KA": "tohat", "Ungi KA": "ung", "BoTiKa": "botika" };
  var MON = ["jan.", "febr.", "márc.", "ápr.", "máj.", "jún.", "júl.", "aug.", "szept.", "okt.", "nov.", "dec."];
  var MONF = ["Január", "Február", "Március", "Április", "Május", "Június", "Július", "Augusztus", "Szeptember", "Október", "November", "December"];
  var WD = ["vasárnap", "hétfő", "kedd", "szerda", "csütörtök", "péntek", "szombat"];
  var JOIN = "https://docs.google.com/forms/d/e/1FAIpQLSclA2RhXwaBG1devkXjagt2tkEIuiBjUSBODRzghQhLW29TBg/viewform";

  var state = { events: [], news: [], updated: null, offline: false, filter: "all", showPast: false,
                editor: false, email: null, suggestions: [], sources: [], loginSent: false, pushMsg: "" };
  var today = new Date(); today.setHours(0, 0, 0, 0);

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function dt(s) { if (!s) return null; var p = String(s).slice(0, 10).split("-"); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function orgColor(o) { return "var(--" + (ORGS[o] || "krisz") + ")"; }
  function endOf(e) { return dt(e.end_date || e.start_date); }
  function dateLabel(e) {
    var a = dt(e.start_date); if (!a) return (e.details && e.details.dateText) ? e.details.dateText : "Időpont hamarosan";
    var t = a.getFullYear() + ". " + MON[a.getMonth()] + " " + a.getDate() + ".";
    if (e.end_date) { var b = dt(e.end_date); t += " – " + (b.getMonth() !== a.getMonth() ? MON[b.getMonth()] + " " : "") + b.getDate() + "."; }
    return t + " (" + WD[a.getDay()] + ")";
  }
  function daysTo(d) { return Math.round((d - today) / 864e5); }
  function fmtStamp(iso) {
    if (!iso) return "";
    var d = new Date(iso); function p(n) { return (n < 10 ? "0" : "") + n; }
    return d.getFullYear() + "." + p(d.getMonth() + 1) + "." + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }
  function store(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function load(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }

  /* ---------- data ---------- */
  function fetchData() {
    var remote = sb ? Promise.all([
      sb.from("events").select("*").order("start_date", { ascending: true, nullsFirst: false }),
      sb.from("news").select("*").order("published_on", { ascending: false }).limit(40),
      sb.from("notifications").select("id, title, body, url, created_at, expires_at").or("expires_at.is.null,expires_at.gt." + new Date().toISOString()).order("created_at", { ascending: false }).limit(20),
      sb.from("messages").select("id, sender, title, body, created_at").order("created_at", { ascending: false }).limit(30)
    ]).then(function (r) {
      if (r[0].error || r[1].error) throw (r[0].error || r[1].error);
      var upd = r[0].data.reduce(function (m, e) { return e.updated_at > m ? e.updated_at : m; }, "");
      return { events: r[0].data, news: r[1].data, notifications: r[2].error ? [] : r[2].data, messages: r[3].error ? [] : r[3].data, updated: upd || new Date().toISOString() };
    }) : Promise.reject(new Error("no-backend"));

    return remote.then(function (d) {
      state.offline = false; store("krisz-data", d); return d;
    }).catch(function () {
      var cached = load("krisz-data");
      if (cached && sb) { state.offline = !navigator.onLine; return cached; }
      return fetch("data.json", { cache: "no-cache" }).then(function (r) { return r.json(); }).catch(function () { return cached || { events: [], news: [], updated: null }; });
    }).then(function (d) {
      state.events = d.events || []; state.news = d.news || []; state.updated = d.updated;
      // A lejárt emlékeztetők (már elmúlt alkalomra szólók) a tárolt adatokból is eltűnnek.
      var nowIso = new Date().toISOString();
      state.notifications = (d.notifications || []).filter(function (n) { return !n.expires_at || n.expires_at > nowIso; });
      if (navigator.serviceWorker && navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage("clear-expired");
      state.messages = d.messages || [];
      renderAlkalmak(); renderHirek(); renderErtesitesek(); renderUzenetek();
      // A Szerkesztő listája is frissüljön, de ne írjuk felül, ha épp gépel valaki.
      if (state.editor && !state.qeEdit && !$("v-szerk").contains(document.activeElement)) renderSzerk();
      if (!$("v-uzenetek").hidden) markMsgSeen();
      if (!$("v-ertesitesek").hidden) markSeen();
      $("offline").hidden = !state.offline;
    });
  }

  /* ---------- views ---------- */
  function sorted() {
    return state.events.slice().sort(function (a, b) {
      if (!a.start_date) return 1; if (!b.start_date) return -1;
      return a.start_date < b.start_date ? -1 : a.start_date > b.start_date ? 1 : 0;
    });
  }

  function renderAlkalmak() {
    var evs = sorted();
    var next = evs.filter(function (e) { return e.start_date && !e.cancelled && endOf(e) >= today; })[0];
    var h = pushBanner();
    if (next) {
      var d = dt(next.start_date), n = daysTo(d);
      h += '<article class="feature">' + (next.image || next.poster ? '<img class="fimg' + (next.image ? "" : " plakat") + '" src="' + esc(next.image || next.poster) + '" alt="" loading="lazy" onerror="this.remove()">' : "") + '<div class="bigdate"><div class="d">' + d.getDate() + '</div><div class="m">' + MON[d.getMonth()] + '</div><div class="w">' + WD[d.getDay()] + '</div></div><div>' +
        '<div class="eyebrow">Következő alkalom</div><h1>' + esc(next.title) + '</h1><p>' + esc((next.orgs || []).join(" · ")) + (next.place ? " · " + esc(next.place) : "") + (next.time ? " · " + esc(next.time) : "") + '</p>' +
        '<div class="count">' + (n <= 0 ? "Ma!" : n === 1 ? "Holnap" : n + " nap múlva") + '</div><div class="btnrow">' +
        (next.registration_url ? '<a class="btn light" href="' + esc(next.registration_url) + '" target="_blank" rel="noopener">Regisztrálok</a>' : "") +
        (next.url ? '<a class="btn ' + (next.registration_url ? "ghost" : "light") + '" href="' + esc(next.url) + '" target="_blank" rel="noopener">Részletek</a>' : "") +
        '<button class="btn ghost" data-share="' + esc(next.id) + '">Megosztás</button></div></div></article>';
    }
    h += '<h2 class="sec">Alkalmaink</h2><div class="chips" role="group" aria-label="Szervező szerint">';
    h += '<button class="chip" data-f="all" aria-pressed="' + (state.filter === "all") + '">Mind</button>';
    Object.keys(ORGS).forEach(function (o) {
      h += '<button class="chip" data-f="' + esc(o) + '" aria-pressed="' + (state.filter === o) + '" style="--c:' + orgColor(o) + '"><span class="dot"></span>' + esc(o) + "</button>";
    });
    h += "</div>";
    var list = evs.filter(function (e) { return state.filter === "all" || (e.orgs || []).indexOf(state.filter) > -1; });
    var vis = list.filter(function (e) { return !e.start_date || endOf(e) >= today || state.showPast; });
    if (!vis.length) h += '<p class="empty">' + (state.events.length ? "Ennél a szervezőnél most nincs közelgő alkalom." : "Még nincsenek alkalmak feltöltve.") + "</p>";
    var lastM = null;
    vis.forEach(function (e) {
      var d = dt(e.start_date), key = d ? d.getFullYear() + "-" + d.getMonth() : "tbd";
      if (key !== lastM) { h += '<div class="month">' + (d ? MONF[d.getMonth()] + (d.getFullYear() !== today.getFullYear() ? " " + d.getFullYear() : "") : "Időpont egyeztetés alatt") + "</div>"; lastM = key; }
      var past = d && endOf(e) < today;
      var reg = e.registration_url && !e.cancelled && !past;
      var info = !e.cancelled && e.url;
      h += '<article class="ev' + (past ? " past" : "") + (e.cancelled ? " cancelled" : "") + '" id="e-' + esc(e.id) + '"><div class="date">' +
        (d ? '<div class="d">' + d.getDate() + (e.end_date ? '<span style="font-size:15px">–' + dt(e.end_date).getDate() + "</span>" : "") + '</div><div class="m">' + MON[d.getMonth()] + "</div>" : '<div class="tbd">hamarosan</div>') +
        '</div><div class="body"><h3>' + esc(e.title) + '</h3><div class="meta">' + (e.cancelled ? '<span class="cx">Elmaradt</span>' : "") +
        (e.orgs || []).map(function (o) { return '<span class="org" style="--c:' + orgColor(o) + '">' + esc(o) + "</span>"; }).join("") +
        "<span>" + (e.place ? esc(e.place) : "Helyszín hamarosan") + '</span></div><div class="meta">' + esc(dateLabel(e)) + (e.time ? " · " + esc(e.time) : "") + "</div>" +
        (reg ? '<a class="btn primary reg" href="' + esc(e.registration_url) + '" target="_blank" rel="noopener">Regisztrálok</a>' : "") +
        (e.description || e.image || e.poster ? "<details><summary>" + (past ? "Milyen volt?" : "Mi lesz ott?") + "</summary>" +
          (e.image ? '<img class="evimg" src="' + esc(e.image) + '" alt="" loading="lazy" onerror="this.remove()">' : "") +
          (e.description ? "<p>" + esc(e.description) + "</p>" : "") +
          (e.poster && !past ? '<a href="' + esc(e.poster) + '" target="_blank" rel="noopener"><img class="evposter" src="' + esc(e.poster) + '" alt="Plakát" loading="lazy" onerror="this.remove()"></a>' : "") +
          (info ? '<a class="more" href="' + esc(e.url) + '" target="_blank" rel="noopener">Bővebben a krisz.org-on →</a>' : "") + "</details>" : "") +
        '<div class="tags">' + (e.tags || []).map(function (t) { return '<span class="tag">#' + esc(t) + "</span>"; }).join("") + "</div></div></article>";
    });
    h += '<div class="actions" style="margin-top:6px"><button class="btn line" id="pastBtn">' + (state.showPast ? "Elmúlt alkalmak elrejtése" : "Elmúlt alkalmak mutatása") + "</button></div>";
    if (state.updated) h += '<div class="fresh">Frissítve: ' + esc(fmtStamp(state.updated)) + "</div>";
    h += '<div class="status" id="shareStatus" role="status"></div>';
    $("v-alkalmak").innerHTML = h;
  }

  /* ---------- értesítések előzménye ---------- */
  function lastSeen() { return load("krisz-notif-seen") || ""; }
  function updateBell() {
    var seen = lastSeen();
    var n = (state.notifications || []).filter(function (x) { return x.created_at > seen; }).length;
    var b = $("bellBadge"); b.hidden = !n; b.textContent = n > 9 ? "9+" : n;
    $("bellBtn").setAttribute("aria-label", n ? "Értesítések, " + n + " új" : "Értesítések");
  }
  function relTime(iso) {
    var d = new Date(iso), now = new Date();
    var mins = Math.round((now - d) / 60000);
    if (mins < 1) return "most";
    if (mins < 60) return mins + " perce";
    var hrs = Math.round(mins / 60);
    if (hrs < 24 && d.getDate() === now.getDate()) return "ma " + fmtStamp(iso).slice(11);
    var y = new Date(now); y.setDate(now.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return "tegnap " + fmtStamp(iso).slice(11);
    return fmtStamp(iso);
  }
  function renderErtesitesek() {
    var seen = state.seenBefore != null ? state.seenBefore : lastSeen();
    var list = state.notifications || [];
    var h = '<h2 class="sec" style="margin-top:4px">Értesítések</h2>';
    if (!list.length) h += '<p class="empty">Még nem küldtünk értesítést. Ha új alkalom lesz, vagy változik valami, itt is megtalálod.</p>';
    else h += '<p class="note">Az utolsó ' + list.length + ' értesítés.</p>';
    list.forEach(function (x) {
      var isNew = x.created_at > seen;
      h += '<article class="notif' + (isNew ? " is-new" : "") + '"><div class="notif-top"><h3>' + esc(x.title) + '</h3><time datetime="' + esc(x.created_at) + '">' + esc(relTime(x.created_at)) + '</time></div>' +
        (x.body ? "<p>" + esc(x.body) + "</p>" : "") + '<button class="linkbtn" data-goto="alkalmak">Alkalmak megnyitása →</button></article>';
    });
    $("v-ertesitesek").innerHTML = h;
    updateBell();
  }
  function markSeen() {
    var list = state.notifications || [];
    if (state.seenBefore == null) state.seenBefore = lastSeen();
    if (list.length) store("krisz-notif-seen", list[0].created_at);
    renderErtesitesek();
  }

  /* ---------- üzenetek (egyoldalú, a vezetőségtől) ---------- */
  var SENDERS = ["KRISZ vezetőség", "A fejlesztő", "Tóni, a KRISZ elnöke"];
  function renderUzenetek() {
    var seen = state.msgSeenBefore != null ? state.msgSeenBefore : (load("krisz-msg-seen") || "");
    var list = state.messages || [];
    var h = '<h2 class="sec" style="margin-top:4px">Üzenetek</h2>';
    if (!list.length) h += '<p class="empty">Még nincs üzenet. Ha a vezetőség vagy a fejlesztő fontosat üzen, itt találod, és a telefonod is jelez.</p>';
    list.forEach(function (m) {
      var isNew = m.created_at > seen;
      h += '<article class="msg' + (isNew ? " is-new" : "") + '" id="m-' + m.id + '"><div class="msg-from"><span class="msg-avatar" aria-hidden="true">' + esc((m.sender || "K").trim().charAt(0).toUpperCase()) + '</span><div><b>' + esc(m.sender) + '</b><time datetime="' + esc(m.created_at) + '">' + esc(relTime(m.created_at)) + '</time></div></div>' +
        "<h3>" + esc(m.title) + "</h3>" + (m.body ? '<p class="msg-body">' + esc(m.body) + "</p>" : "") +
        (state.editor ? '<div class="msg-admin" data-mid="' + m.id + '"><button class="linkbtn" data-delmsg="' + m.id + '">Üzenet törlése</button></div>' : "") + "</article>";
    });
    $("v-uzenetek").innerHTML = h;
    var n = list.filter(function (m) { return m.created_at > (load("krisz-msg-seen") || ""); }).length;
    var b = $("msgBadge"); b.hidden = !n; b.textContent = n > 9 ? "9+" : n;
  }
  function markMsgSeen() {
    var list = state.messages || [];
    if (state.msgSeenBefore == null) state.msgSeenBefore = load("krisz-msg-seen") || "";
    if (list.length) store("krisz-msg-seen", list[0].created_at);
    renderUzenetek();
  }

  function tile(t, s, u) { return '<a class="tile" href="' + esc(u) + '" target="_blank" rel="noopener"><b>' + esc(t) + "</b><span>" + esc(s) + "</span></a>"; }

  function renderHirek() {
    var h = '<h2 class="sec" style="margin-top:4px">Hírek</h2>';
    if (!state.news.length) h += '<p class="empty">Még nincs hír.</p>';
    state.news.forEach(function (n) {
      h += '<article class="news">' + (n.image ? '<img class="nimg" src="' + esc(n.image) + '" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">' : "") +
        '<div class="nmeta"><time datetime="' + esc(n.published_on) + '">' + esc(String(n.published_on).replace(/-/g, ".")) + "</time>" + (n.source ? '<span class="src-name">' + esc(n.source) + "</span>" : "") + "</div><h3>" + esc(n.title) + "</h3><p>" + esc(n.body) + "</p>" +
        (n.url ? '<a class="more" style="color:var(--accent);font-weight:600;font-size:13px" href="' + esc(n.url) + '" target="_blank" rel="noopener">Elolvasom →</a>' : "") + "</article>";
    });
    h += '<h2 class="sec">Olvasnivaló és segédanyag</h2><div class="grid">' +
      tile("Összes segédanyag", "Óravázlatok, játékok, filmek, imafüzetek", "https://krisz.org/segedanyagok") +
      tile("Tesó Blog", "Írások fiataloknak", "https://www.teso.blog/") +
      tile("Ifióravázlatok", "Segédanyag ifivezetőknek", "https://krisz.org/segedanyagok/ifioravazlatok") +
      tile("Imafüzetek", "Az imahét füzetei", "https://krisz.org/segedanyagok/imafuzetek") +
      tile("Bibliapp", "Biblia, énekeskönyv, Kalauz", "https://apps.apple.com/app/id1345626787") + "</div>";
    $("v-hirek").innerHTML = h;
  }

  function crow(k, v) { return '<div class="crow"><div><div class="k">' + esc(k) + '</div><div class="v">' + esc(v) + '</div></div><button class="copy" data-copy="' + esc(v) + '">Másolás</button></div>'; }

  var isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  var standalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  var deferredInstall = null;

  function pushSupported() { return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window; }

  function renderKapcsolat() {
    var h = '<h2 class="sec" style="margin-top:4px">Felületeink</h2><div class="grid">' +
      tile("Instagram", "@kriszifjusag", "https://www.instagram.com/kriszifjusag") +
      tile("Facebook", "kriszkriszkozosseg", "https://www.facebook.com/kriszkriszkozosseg") +
      tile("TikTok", "@kriszifi", "https://www.tiktok.com/@kriszifi") +
      tile("YouTube", "@kriszifjusag", "https://www.youtube.com/@kriszifjusag") +
      tile("Threads", "@kriszifjusag", "https://www.threads.net/@kriszifjusag") +
      tile("Weboldal", "krisz.org", "https://krisz.org") +
      tile("Énekeskönyv", "Külön is telepíthető", "https://krisz-enekeskonyv.netlify.app/") + "</div>";
    h += '<h2 class="sec">Értesítések</h2><div class="panel" id="pushPanel">' + pushPanel() + "</div>";
    if (!standalone) {
      h += '<div class="install"><b>Tedd ki a kezdőképernyőre</b>' +
        (deferredInstall ? '<div class="actions" style="margin-top:8px"><button class="btn primary" id="installBtn">Telepítés</button></div>' :
          "<ol><li>iPhone: Safari → Megosztás → „Főképernyőhöz adás”.</li><li>Android: Chrome → ⋮ menü → „Hozzáadás a kezdőképernyőhöz”.</li></ol>") + "</div>";
    }
    h += '<h2 class="sec">Írj nekünk</h2><div class="panel"><p class="note" style="margin-top:0">Kérdésed, ötleted vagy visszajelzésed van? Írj e-mailt, és a KRISZ csapata válaszol.</p>' +
      '<a class="btn primary" id="mailBtn" href="#" target="_blank" rel="noopener">E-mail írása</a></div>';
    h += '<h2 class="sec">Elérhetőségek</h2><div class="contact">' + crow("E-mail", "kriszpont@gmail.com") + crow("Telefon", "+38 099 254 8127") + crow("KRISZ pont", "Széchenyi út 48., Beregszász") + "</div>";
    h += '<h2 class="sec">Csatlakoznál?</h2><div class="actions"><a class="btn primary" href="' + JOIN + '" target="_blank" rel="noopener">KRISZ tag leszek!</a><a class="btn line" href="https://krisz.org/tamogatas" target="_blank" rel="noopener">Támogatás</a></div>';
    h += '<div class="status" id="copyStatus" role="status"></div>';
    h += '<div class="foot">' + (state.editor ? "Belépve: " + esc(state.email) + ' · <button class="linkbtn" id="logoutBtn">Kilépés</button>' : sb ? '<button class="linkbtn" id="editorLogin">Belépés szerkesztőknek</button>' : "") + "</div>";
    $("v-kapcsolat").innerHTML = h;
  }

  function pushPanel() {
    if (!sb || !CFG.vapidPublicKey) return '<p class="note" style="margin:0">Az értesítések hamarosan érkeznek.</p>';
    if (!pushSupported()) {
      if (isIOS && !standalone) return '<p class="note" style="margin:0">iPhone-on előbb tedd ki az appot a kezdőképernyőre (lásd lent), majd onnan megnyitva kapcsold be az értesítéseket.</p>';
      return '<p class="note" style="margin:0">Ez a böngésző nem támogatja az értesítéseket.</p>';
    }
    if (Notification.permission === "denied") return '<p class="note" style="margin:0">Az értesítések le vannak tiltva. A telefon beállításaiban, ennél az appnál kapcsolhatod vissza.</p>';
    var on = load("krisz-push") === true && Notification.permission === "granted";
    return "<h3>" + (on ? "Értesítések bekapcsolva" : "Szólunk, ha új alkalom van") + '</h3><p class="note">' +
      (on ? "Ezen az eszközön kapsz értesítést az új alkalmakról és fontos hírekről." : "Csak akkor írunk, ha új alkalom van, változik valami, vagy fontos hír érkezik.") + "</p>" +
      (on ? "" : '<button class="btn primary" id="pushBtn">Értesítések bekapcsolása</button>') +
      '<div class="status" id="pushStatus" role="status">' + esc(state.pushMsg) + "</div>";
  }

  function urlB64(base64) {
    var pad = "=".repeat((4 - base64.length % 4) % 4);
    var raw = atob((base64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  // Feliratkozás és mentés az adatbázisba. Engedélyt nem kér, csak ha már megvan.
  function subscribeAndSave() {
    return navigator.serviceWorker.ready.then(function (reg) {
      return reg.pushManager.getSubscription().then(function (s) {
        return s || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64(CFG.vapidPublicKey) });
      });
    }).then(function (sub) {
      var j = sub.toJSON();
      return sb.from("push_subscriptions").insert({ endpoint: j.endpoint, subscription: j }).then(function (r) {
        if (r.error && r.error.code !== "23505") throw new Error("A feliratkozást nem sikerült elmenteni. Próbáld újra később.");
        store("krisz-push", true);
      });
    });
  }

  function enablePush() {
    ["pushBtn", "pushBtn2"].forEach(function (id) { if ($(id)) $(id).disabled = true; });
    ["pushStatus", "pushStatus2"].forEach(function (id) { if ($(id)) $(id).textContent = "Engedély kérése…"; });
    return Notification.requestPermission().then(function (perm) {
      if (perm !== "granted") throw new Error("Nem engedélyezted az értesítéseket.");
      return subscribeAndSave();
    }).then(function () {
      state.pushMsg = ""; renderKapcsolat(); renderAlkalmak(); return true;
    }).catch(function (e) {
      state.pushMsg = e.message || "Nem sikerült bekapcsolni."; renderKapcsolat(); renderAlkalmak(); return false;
    });
  }

  // Értesítések állapota: on / off (bekapcsolható) / ios (előbb kezdőképernyőre kell tenni) / denied / na
  function pushStatus() {
    if (!sb || !CFG.vapidPublicKey) return "na";
    if (!pushSupported()) return isIOS && !standalone ? "ios" : "na";
    if (Notification.permission === "denied") return "denied";
    return load("krisz-push") === true && Notification.permission === "granted" ? "on" : "off";
  }

  // Jól látható sáv az Alkalmak fül tetején, amíg az értesítések nincsenek bekapcsolva.
  function pushBanner() {
    var s = pushStatus();
    if (s === "off") return '<div class="pushbar"><div class="pb-text"><b>Kapcsold be az értesítéseket!</b><span>Szólunk, ha új alkalom van, vagy változik valami.</span></div>' +
      '<button class="btn primary" id="pushBtn2">Bekapcsolom</button><div class="status" id="pushStatus2" role="status">' + esc(state.pushMsg) + "</div></div>";
    if (s === "ios") return '<div class="pushbar"><div class="pb-text"><b>Értesítések iPhone-on</b><span>Tedd ki az appot a kezdőképernyőre (Safari → Megosztás → „Főképernyőhöz adás”), és onnan megnyitva bekapcsolhatod.</span></div></div>';
    if (s === "denied") return '<div class="pushbar muted"><div class="pb-text"><b>Az értesítések le vannak tiltva</b><span>A telefon beállításaiban, ennél az appnál (vagy a böngészőnél) engedélyezheted újra.</span></div></div>';
    return "";
  }

  // Első indításkor (telepített appban) egyetlen gombnyomással bekapcsolható üdvözlő képernyő.
  function maybeWelcome() {
    if (!sb || !CFG.vapidPublicKey || !pushSupported()) return;
    if (Notification.permission === "granted") { subscribeAndSave().catch(function () {}); return; }
    if (Notification.permission !== "default") return;
    if (!standalone && isIOS) return;
    var later = load("krisz-welcome-later");
    if (later && Date.now() - later < 3 * 864e5) return;
    var el = document.createElement("div");
    el.className = "welcome"; el.setAttribute("role", "dialog"); el.setAttribute("aria-modal", "true"); el.setAttribute("aria-labelledby", "wTitle");
    el.innerHTML = '<div class="welcome-card"><span class="logo welcome-logo" aria-hidden="true"></span>' +
      '<h2 id="wTitle">Szia! Üdv a KRISZ appban.</h2>' +
      '<p>Kapcsold be az értesítéseket, és szólunk, ha új alkalom van, vagy változik valami. Ritkán írunk, csak ha fontos.</p>' +
      '<button class="btn primary welcome-go" id="wGo">Értesítések bekapcsolása</button>' +
      '<p class="welcome-hint">A következő ablakban válaszd az <b>Engedélyezés</b> gombot.</p>' +
      '<button class="linkbtn" id="wLater">Most nem</button><div class="status" id="wStatus" role="status"></div></div>';
    document.body.appendChild(el);
    $("wGo").focus();
    $("wGo").addEventListener("click", function () {
      $("wGo").disabled = true; $("wStatus").textContent = "Egy pillanat…";
      Notification.requestPermission().then(function (perm) {
        if (perm !== "granted") { el.remove(); store("krisz-welcome-later", Date.now()); renderKapcsolat(); renderAlkalmak(); return; }
        return subscribeAndSave().then(function () {
          $("wStatus").textContent = "Kész! Mostantól szólunk az újdonságokról.";
          renderKapcsolat(); renderAlkalmak(); setTimeout(function () { el.remove(); }, 1400);
        });
      }).catch(function () { $("wGo").disabled = false; $("wStatus").textContent = "Nem sikerült. Próbáld újra, vagy később a Felületeink fülön."; });
    });
    $("wLater").addEventListener("click", function () { store("krisz-welcome-later", Date.now()); el.remove(); });
  }

  /* ---------- editor ---------- */
  function renderLogin() {
    var h = '<h2 class="sec" style="margin-top:4px">Belépés szerkesztőknek</h2>';
    if (state.loginSent) {
      h += '<div class="panel"><h3>Nézd meg a postafiókodat</h3><p class="note" style="margin:0">Küldtünk egy belépő linket. Nyisd meg ugyanazon az eszközön.</p></div>';
    } else {
      h += '<form class="panel" id="loginForm"><div class="field"><label for="loginEmail">E-mail cím</label><input id="loginEmail" type="email" autocomplete="email" required placeholder="kriszpont@gmail.com"></div>' +
        '<button class="btn primary" type="submit">Belépő link küldése</button><div class="status" id="loginStatus" role="status"></div></form>';
    }
    h += '<button class="linkbtn" data-goto="kapcsolat">← Vissza</button>';
    $("v-szerk").innerHTML = h;
  }

  function loadEditorData() {
    return Promise.all([
      sb.from("suggestions").select("*").eq("status", "pending").order("created_at"),
      sb.from("sources").select("*").order("id")
    ]).then(function (r) {
      state.suggestions = r[0].data || []; state.sources = r[1].data || [];
      renderSzerk();
    });
  }

  function renderSzerk() {
    if (!state.editor) { renderLogin(); return; }
    var byId = {}; state.events.forEach(function (e) { byId[e.id] = e; });
    var lab = { start_date: "Dátum", end_date: "Befejezés", place: "Helyszín", title: "Cím", description: "Leírás", url: "Link", time: "Időpont", registration_url: "Regisztráció", image: "Kép", cancelled: "Elmaradt", tags: "Mi lesz az alkalmon?" };
    var h = quickEdit() + '<h2 class="sec">Javasolt frissítések</h2><p class="note">Az asszisztens összeveti a forrásokat, és ide gyűjti az eltéréseket. Csak az kerül ki, amit jóváhagysz.</p>';
    if (!state.suggestions.length) h += '<p class="empty">Nincs jóváhagyásra váró javaslat.</p>';
    state.suggestions.forEach(function (s) {
      var ev = byId[s.event_id];
      h += '<article class="sug' + (s.is_private ? " private" : "") + (s.kind === "gap" ? " gap" : "") + '"><div class="kind">' + (s.kind === "new" ? "Új alkalom" : s.kind === "gap" ? "Hiányzó adat" : "Módosítás") + "</div><h3>" + esc(s.title) + "</h3>";
      if (s.kind === "update") {
        h += '<div class="diff">';
        Object.keys(s.changes || {}).forEach(function (k) {
          var nv = s.changes[k], ov = ev ? ev[k] : "";
          if (k === "start_date" || k === "end_date") { ov = ov ? dateLabel({ start_date: ov }) : "nincs megadva"; nv = dateLabel({ start_date: nv }); }
          if (typeof nv === "boolean") { nv = nv ? "igen" : "nem"; ov = ov === true ? "igen" : "nem"; }
          if (Array.isArray(nv)) { nv = nv.join(", ") || "semmi"; ov = Array.isArray(ov) ? ov.join(", ") : ov; }
          h += "<span>" + (lab[k] || k) + '</span><span><span class="was">' + esc(ov || "nincs megadva") + '</span> → <span class="now">' + esc(nv) + "</span></span>";
        });
        h += "</div>";
      }
      if (s.kind === "new" && s.new_event) {
        h += '<div class="diff"><span>Dátum</span><span class="now">' + esc(dateLabel(s.new_event)) + '</span><span>Helyszín</span><span class="now">' + esc(s.new_event.place || "–") + "</span></div>";
      }
      h += s.is_private ? '<div class="warn">' + esc(s.reason) + "</div>" : '<p class="note" style="margin-bottom:6px">' + esc(s.reason) + "</p>";
      h += '<div class="from">Forrás: ' + esc(s.source) + '</div><div class="actions">' +
        (s.kind === "gap" ? '<button class="btn line" data-decide="' + s.id + '" data-ok="0">Tudomásul vettem</button>' :
          '<button class="btn primary" data-decide="' + s.id + '" data-ok="1">Jóváhagyom</button><button class="btn line" data-decide="' + s.id + '" data-ok="0">Elvetem</button>') + "</div></article>";
    });
    h += '<div class="status" id="saveStatus" role="status"></div>';

    var lastSender = load("krisz-last-sender") || SENDERS[0];
    h += '<h2 class="sec">Üzenet küldése</h2><p class="note">Rövid, fontos üzenet minden felhasználónak. A telefonjukon értesítésként jelenik meg, és az Üzenetek fülön visszaolvasható. Az alkalmak változásairól nem kell üzenni, arról az app magától szól.</p>' +
      '<form class="panel" id="pushForm"><div class="field"><label for="pSender">Feladó</label><select id="pSender">' +
      SENDERS.map(function (x) { return '<option' + (x === lastSender ? " selected" : "") + ">" + esc(x) + "</option>"; }).join("") + "</select></div>" +
      '<div class="field"><label for="pTitle">Cím</label><input id="pTitle" maxlength="80" required placeholder="Pl. Imádkozzunk együtt a KRISZ hétért!"></div>' +
      '<div class="field"><label for="pBody">Üzenet</label><textarea id="pBody" maxlength="500" placeholder="Pl. Ezen a héten esténként 9-kor gondoljunk egymásra imában."></textarea></div>' +
      '<button class="btn primary" type="submit">Üzenet küldése mindenkinek</button><div class="status" id="pStatus" role="status"></div></form>';

    h += '<h2 class="sec">Források</h2><p class="note">Innen dolgozik az asszisztens. Új forrást a Forráslista dokumentumba másolt linkkel lehet felvenni.</p>';
    state.sources.forEach(function (s) {
      h += '<div class="src"><div><span class="eyebrow">' + esc(s.kind) + "</span><br><b>" + esc(s.name) + '</b></div><span class="st' + (s.status === "Tervezett" ? " plan" : "") + '">' + esc(s.status) + "</span><small>" + esc(s.detail) + (s.checked_at ? " · ellenőrizve: " + esc(fmtStamp(s.checked_at)) : "") + "</small></div>";
    });
    $("v-szerk").innerHTML = h;
    var c = state.suggestions.filter(function (s) { return s.kind !== "gap"; }).length;
    $("badge").hidden = !c; $("badge").textContent = c;
  }

  /* ---------- gyors módosítás: elmaradás, időpont- és helyszínváltozás ---------- */
  function quickEdit() {
    var evs = sorted().filter(function (e) { return !e.start_date || endOf(e) >= today; });
    var h = '<h2 class="sec" style="margin-top:4px">Alkalmak gyors módosítása</h2><p class="note">Ha egy alkalom elmarad, vagy változik az időpontja, a helyszíne: itt azonnal javíthatod. A változásról mindenki értesítést kap kb. 5 percen belül, a krisz.org egy órán belül frissül.</p>';
    if (!evs.length) return h + '<p class="empty">Nincs közelgő alkalom.</p>';
    h += '<div class="qe-list">';
    evs.forEach(function (e) {
      var open = state.qeEdit === e.id;
      h += '<div class="qe' + (e.cancelled ? " cancelled" : "") + '"><div class="qe-head"><div><b>' + esc(e.title) + "</b>" +
        (e.cancelled ? ' <span class="cx">Elmaradt</span>' : "") + (e.is_public === false ? ' <span class="tag">belső</span>' : "") +
        '<div class="meta">' + esc(dateLabel(e)) + (e.time ? " · " + esc(e.time) : "") + (e.place ? " · " + esc(e.place) : "") + "</div></div>" +
        '<div class="qe-btns">' + (open ? "" : '<button class="btn line" data-qe-edit="' + esc(e.id) + '">Módosítás</button>') +
        (e.cancelled ? '<button class="btn line" data-qe-restore="' + esc(e.id) + '">Mégis megtartjuk</button>' :
          state.qeCancel === e.id ? '<button class="btn danger" data-qe-cancelyes="' + esc(e.id) + '">Igen, elmarad</button><button class="linkbtn" data-qe-close="1">Mégse</button>' :
          '<button class="btn line" data-qe-cancel="' + esc(e.id) + '">Elmarad</button>') + "</div></div>";
      if (open) {
        h += '<form class="qe-form" id="qeForm" data-id="' + esc(e.id) + '">' +
          '<div class="field"><label for="qeTitle">Cím</label><input id="qeTitle" value="' + esc(e.title) + '" required></div>' +
          '<div class="qe-row"><div class="field"><label for="qeStart">Kezdőnap</label><input id="qeStart" type="date" value="' + esc(e.start_date || "") + '"></div>' +
          '<div class="field"><label for="qeEnd">Utolsó nap (ha több napos)</label><input id="qeEnd" type="date" value="' + esc(e.end_date || "") + '"></div></div>' +
          '<div class="qe-row"><div class="field"><label for="qeTime">Időpont</label><input id="qeTime" placeholder="pl. 15:00 vagy 10:00-17:00" value="' + esc(e.time || "") + '"></div>' +
          '<div class="field"><label for="qePlace">Helyszín</label><input id="qePlace" value="' + esc(e.place || "") + '"></div></div>' +
          '<div class="field"><label for="qeReg">Regisztrációs link</label><input id="qeReg" type="url" placeholder="https://…" value="' + esc(e.registration_url || "") + '"></div>' +
          '<fieldset class="qe-tags"><legend>Mi lesz az alkalmon?</legend>' +
          PROGRAMELEMEK.map(function (t) {
            return '<label><input type="checkbox" name="qeTag" value="' + esc(t) + '"' + ((e.tags || []).indexOf(t) >= 0 ? " checked" : "") + "> " + esc(t) + "</label>";
          }).join("") + "</fieldset>" +
          '<div class="field"><label for="qeDesc">Leírás</label><textarea id="qeDesc" rows="4">' + esc(e.description || "") + "</textarea></div>" +
          '<div class="actions"><button class="btn primary" type="submit">Mentés</button><button class="linkbtn" type="button" data-qe-close="1">Mégse</button></div></form>';
      }
      h += "</div>";
    });
    h += '</div><div class="status" id="qeStatus" role="status">' + esc(state.qeMsg || "") + "</div>";
    return h;
  }

  function qeSave(id, patch) {
    state.qeMsg = "Mentés…"; var st = $("qeStatus"); if (st) st.textContent = state.qeMsg;
    patch.updated_at = new Date().toISOString();
    return sb.from("events").update(patch).eq("id", id).then(function (r) {
      if (r.error) throw r.error;
      state.qeEdit = null; state.qeCancel = null;
      state.qeMsg = "Mentve. Az értesítés pár percen belül kimegy, a krisz.org egy órán belül frissül.";
      return fetchData();
    }).then(function () { renderSzerk(); }).catch(function (e) {
      state.qeMsg = "Nem sikerült menteni: " + (e.message || "ismeretlen hiba"); renderSzerk();
    });
  }

  function decide(id, ok, btn) {
    var st = $("saveStatus"); var s = state.suggestions.filter(function (x) { return x.id === id; })[0];
    btn.disabled = true; if (st) st.textContent = "Mentés…";
    sb.rpc("decide_suggestion", { sid: id, approve: ok }).then(function (r) {
      if (r.error) throw r.error;
      return Promise.all([fetchData(), loadEditorData()]);
    }).then(function () {
      var st2 = $("saveStatus");
      if (st2) st2.textContent = ok && s && s.kind !== "gap" ? "Jóváhagyva. Mindenkinél frissül, és pár percen belül értesítést kapnak róla." : "Rendben, lezártuk.";
    }).catch(function (e) {
      btn.disabled = false; var st3 = $("saveStatus"); if (st3) st3.textContent = "Nem sikerült menteni: " + (e.message || "ismeretlen hiba");
    });
  }

  function setSession(session) {
    var email = session && session.user && session.user.email;
    if (!email) { state.editor = false; state.email = null; $("tabSzerk").hidden = true; renderKapcsolat(); return; }
    sb.rpc("is_editor").then(function (r) {
      state.editor = !!r.data; state.email = email; renderUzenetek();
      $("tabSzerk").hidden = !state.editor;
      renderKapcsolat();
      if (state.editor) { loadEditorData(); if (location.hash.indexOf("access_token") > -1) { history.replaceState(null, "", location.pathname); show("szerk"); } }
      else { renderLogin(); var st = $("loginStatus"); if (st) st.textContent = "Ez a cím nincs szerkesztőként felvéve."; }
    });
  }

  /* ---------- navigation & events ---------- */
  var VIEWS = ["alkalmak", "uzenetek", "hirek", "ertesitesek", "enekek", "kapcsolat", "szerk"];
  function show(v) {
    if (VIEWS.indexOf(v) < 0) v = "alkalmak";
    document.querySelectorAll("nav.tabs button").forEach(function (b) { if (b.dataset.v === v) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
    VIEWS.forEach(function (x) { $("v-" + x).hidden = x !== v; });
    if (v === "szerk" && !state.editor) renderLogin();
    document.body.classList.toggle("songs-open", v === "enekek");
    if (v === "ertesitesek") markSeen(); else state.seenBefore = null;
    if (v === "uzenetek") markMsgSeen(); else state.msgSeenBefore = null;
    $("bellBtn").classList.toggle("on", v === "ertesitesek");
    if (v === "enekek") openSongbook();
    if (location.hash !== "#" + v && location.hash.indexOf("access_token") < 0) history.replaceState(null, "", "#" + v);
    window.scrollTo(0, 0);
  }
  document.querySelectorAll("nav.tabs button").forEach(function (b) { b.addEventListener("click", function () { show(b.dataset.v); }); });

  // Énekeskönyv: első megnyitáskor töltjük be, utána a fülváltások között megmarad.
  var SONGBOOK = "https://krisz-enekeskonyv.netlify.app/";
  function sizeSongbook() {
    var top = document.querySelector("header.top").getBoundingClientRect().height;
    var bottom = document.querySelector("nav.tabs").getBoundingClientRect().height;
    var bar = document.querySelector(".songbar").getBoundingClientRect().height;
    document.documentElement.style.setProperty("--chrome-h", (top + bottom + bar) + "px");
  }
  function openSongbook() {
    sizeSongbook();
    var box = $("songframe");
    if (box.firstChild) return;
    if (!navigator.onLine) { box.innerHTML = '<p class="empty">Az énekeskönyv első megnyitásához internet kell. Utána internet nélkül is működik.</p>'; return; }
    var f = document.createElement("iframe");
    f.src = SONGBOOK; f.title = "KRISZ Énekeskönyv"; f.setAttribute("allow", "fullscreen; screen-wake-lock");
    box.appendChild(f);
  }
  window.addEventListener("resize", function () { if (document.body.classList.contains("songs-open")) sizeSongbook(); });
  window.addEventListener("online", function () { var box = $("songframe"); if (box && !box.querySelector("iframe")) box.innerHTML = ""; });

  function copyText(t, statusId, msg) {
    var st = $(statusId);
    try { navigator.clipboard.writeText(t).then(function () { if (st) st.textContent = msg; }, function () { if (st) st.textContent = t; }); }
    catch (e) { if (st) st.textContent = t; }
  }

  document.addEventListener("click", function (ev) {
    var t = ev.target.closest("button,a"); if (!t) return;
    if (t.dataset.f) { state.filter = t.dataset.f; renderAlkalmak(); return; }
    if (t.id === "pastBtn") { state.showPast = !state.showPast; renderAlkalmak(); return; }
    if (t.dataset.share) {
      var e = state.events.filter(function (x) { return x.id === t.dataset.share; })[0];
      var link = (e && e.url) || location.href.split("#")[0];
      if (navigator.share) { navigator.share({ title: e ? e.title : "KRISZ", text: e ? e.title + " – " + dateLabel(e) : "", url: link }).catch(function () {}); }
      else copyText(link, "shareStatus", "A link a vágólapon van.");
      return;
    }
    if (t.dataset.copy) { copyText(t.dataset.copy, "copyStatus", "Kimásolva: " + t.dataset.copy); return; }
    if (t.id === "pushBtn" || t.id === "pushBtn2") { enablePush(); return; }
    if (t.id === "bellBtn") { show("ertesitesek"); return; }
    if (t.id === "mailBtn") {
      // A címet az Elérhetőségek közül veszi, így csak egy helyen kell karbantartani.
      ev.preventDefault();
      var mc = document.querySelector('.contact [data-copy*="@"]');
      if (mc) location.href = "mailto:" + mc.dataset.copy + "?subject=" + encodeURIComponent("Üzenet a KRISZ appból");
      return;
    }
    if (t.id === "installBtn" && deferredInstall) { deferredInstall.prompt(); deferredInstall.userChoice.finally(function () { deferredInstall = null; renderKapcsolat(); }); return; }
    if (t.id === "editorLogin") { show("szerk"); return; }
    if (t.id === "logoutBtn") { sb.auth.signOut().then(function () { show("alkalmak"); }); return; }
    if (t.dataset.goto) { show(t.dataset.goto); return; }
    if (t.dataset.decide) { decide(t.dataset.decide, t.dataset.ok === "1", t); return; }
    if (t.dataset.qeEdit) { state.qeEdit = t.dataset.qeEdit; state.qeCancel = null; state.qeMsg = ""; renderSzerk(); var f = $("qeTitle"); if (f) f.focus(); return; }
    if (t.dataset.qeCancel) { state.qeCancel = t.dataset.qeCancel; state.qeEdit = null; state.qeMsg = ""; renderSzerk(); return; }
    if (t.dataset.qeClose) { state.qeCancel = null; state.qeEdit = null; renderSzerk(); return; }
    if (t.dataset.qeCancelyes) { t.disabled = true; qeSave(t.dataset.qeCancelyes, { cancelled: true }); return; }
    if (t.dataset.qeRestore) { t.disabled = true; qeSave(t.dataset.qeRestore, { cancelled: false }); return; }
    if (t.dataset.delmsg) {
      var box = t.parentNode;
      box.innerHTML = '<span class="note" style="margin:0">Biztosan törlöd mindenkinél?</span> <button class="linkbtn" data-delyes="' + t.dataset.delmsg + '">Igen, törlöm</button> <button class="linkbtn" data-delno="1">Mégse</button>';
      return;
    }
    if (t.dataset.delno) { renderUzenetek(); return; }
    if (t.dataset.delyes) {
      sb.from("messages").delete().eq("id", +t.dataset.delyes).then(function (r) {
        if (r.error) { t.parentNode.textContent = "Nem sikerült törölni."; return; }
        fetchData();
      });
      return;
    }
  });

  document.addEventListener("submit", function (ev) {
    ev.preventDefault();
    if (ev.target.id === "loginForm") {
      var email = $("loginEmail").value.trim(), st = $("loginStatus");
      st.textContent = "Küldés…";
      sb.auth.signInWithOtp({ email: email, options: { shouldCreateUser: true, emailRedirectTo: location.origin + location.pathname } }).then(function (r) {
        if (r.error) { st.textContent = r.error.status === 429 ? "Túl sok kérés. Várj pár percet, és próbáld újra." : "Nem sikerült elküldeni: " + r.error.message; return; }
        state.loginSent = true; renderLogin();
      });
    }
    if (ev.target.id === "qeForm") {
      var start = $("qeStart").value || null, end = $("qeEnd").value || null;
      if (end && start && end < start) { $("qeStatus").textContent = "Az utolsó nap nem lehet a kezdőnap előtt."; return; }
      if (end && end === start) end = null;
      ev.target.querySelector("button[type=submit]").disabled = true;
      qeSave(ev.target.dataset.id, { title: $("qeTitle").value.trim(), start_date: start, end_date: end,
        time: $("qeTime").value.trim(), place: $("qePlace").value.trim(), registration_url: $("qeReg").value.trim(),
        description: $("qeDesc").value.trim(),
        tags: Array.prototype.map.call(ev.target.querySelectorAll('input[name=qeTag]:checked'), function (c) { return c.value; }) });
      return;
    }
    if (ev.target.id === "pushForm") {
      var ps = $("pStatus"), btn = ev.target.querySelector("button");
      btn.disabled = true; ps.textContent = "Küldés…";
      var sender = $("pSender").value; store("krisz-last-sender", sender);
      sb.functions.invoke("send-push", { body: { title: $("pTitle").value, body: $("pBody").value, sender: sender } }).then(function (r) {
        btn.disabled = false;
        if (r.error) { ps.textContent = "Nem sikerült elküldeni. Próbáld újra később."; return; }
        ps.textContent = "Elküldve. Megjelent az Üzenetek fülön" + (r.data.total ? ", és " + r.data.total + " feliratkozott telefonra megy értesítés." : ". Értesítésre még senki nem iratkozott fel.");
        $("pTitle").value = ""; $("pBody").value = "";
        fetchData();
      });
    }
  });

  // Ha az app már nyitva van, és az értesítésre koppintanak, a megfelelő nézetre ugrunk, és frissítünk
  window.addEventListener("hashchange", function () {
    var h = location.hash.replace("#", "");
    if (VIEWS.indexOf(h) > -1 && h !== "szerk") { fetchData().then(function () { show(h); }); }
  });

  window.addEventListener("beforeinstallprompt", function (e) { e.preventDefault(); deferredInstall = e; renderKapcsolat(); });
  window.addEventListener("online", function () { fetchData(); });
  window.addEventListener("offline", function () { $("offline").hidden = false; });
  document.addEventListener("visibilitychange", function () { if (!document.hidden) fetchData(); });

  /* ---------- start ---------- */
  renderKapcsolat();
  var start = (location.hash || "").replace("#", "");
  show(start.indexOf("access_token") > -1 ? "alkalmak" : start || "alkalmak");
  fetchData();
  if (sb) {
    sb.auth.getSession().then(function (r) { setSession(r.data.session); });
    sb.auth.onAuthStateChange(function (evt, session) { if (evt === "SIGNED_IN" || evt === "SIGNED_OUT") setSession(session); });
  }
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(function () {}).then(function () { setTimeout(maybeWelcome, 600); });
  }

  /* ---------- névtelen használatmérés (GoatCounter) ----------
     Nem gyűjt nevet, e-mailt vagy helyadatot: csak azt, hogy az appot a kezdőképernyőről
     vagy böngészőből nyitották-e meg, illetve ha valaki most telepítette. */
  // A GoatCounter hivatalos count.js szkriptjét használjuk, automatikus számlálás nélkül,
  // és mi küldjük el, hogy kezdőképernyőről vagy böngészőből nyitották-e meg.
  var GC = "https://krisz-app.goatcounter.com/count";
  var gcQueue = [];
  function gcount(path, title) {
    try {
      var g = window.goatcounter;
      if (g && typeof g.count === "function") g.count({ path: path, title: title, event: false });
      else gcQueue.push([path, title]);
    } catch (e) {}
  }
  try {
    window.goatcounter = { no_onload: true };
    var gs = document.createElement("script");
    gs.async = true;
    gs.src = "https://gc.zgo.at/count.js";
    gs.setAttribute("data-goatcounter", GC);
    gs.onload = function () { var q = gcQueue; gcQueue = []; q.forEach(function (x) { gcount(x[0], x[1]); }); };
    document.head.appendChild(gs);
  } catch (e) {}
  gcount(standalone ? "/krisz-app/telepitett" : "/krisz-app/bongeszo",
         standalone ? "KRISZ app – kezdőképernyőről" : "KRISZ app – böngészőből");
  window.addEventListener("appinstalled", function () { gcount("/krisz-app/uj-telepites", "KRISZ app – új telepítés"); });
})();
