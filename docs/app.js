"use strict";

(() => {
  const DATA_URL = "data/companies.json";
  const NONE = "__none__";
  const SEP = "||";
  const TURKEY_BOUNDS = [[35.8, 25.6], [42.2, 44.9]];
  const PRECISION_LABEL = {
    mahalle: "Mahalle düzeyinde",
    ilce: "İlçe merkezi (yaklaşık)",
    il: "İl merkezi (yaklaşık)",
  };
  // Hata bildirimi
  const SITE_URL = "https://urazakgul.github.io/bist-atlas/";
  const ISSUE_URL = "https://github.com/urazakgul/bist-atlas/issues/new";
  const X_HANDLE = "urazdev";

  // ---------- Yardımcılar ----------
  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch]));
  const fold = (s) => String(s ?? "")
    .replace(/İ/g, "i").replace(/I/g, "ı").toLocaleLowerCase("tr")
    .replace(/ç/g, "c").replace(/ğ/g, "g").replace(/ı/g, "i")
    .replace(/ö/g, "o").replace(/ş/g, "s").replace(/ü/g, "u").replace(/i̇/g, "i");
  const trSort = (a, b) => a.localeCompare(b, "tr");
  const titleCase = (s) => String(s ?? "").toLocaleLowerCase("tr")
    .replace(/(^|[\s(/-])(\p{L})/gu, (m, p, ch) => p + ch.toLocaleUpperCase("tr"));
  const debounce = (fn, ms) => {
    let t;
    return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  };

  const sectorKey = (c) => (c.sector_main ? c.sector_main + SEP + (c.sector_sub || "") : NONE);
  const indexKeys = (c) => (c.indices.length ? c.indices : [NONE]);
  const marketKeys = (c) => (c.market.length ? c.market : [NONE]);

  // ---------- Durum ----------
  const state = { q: "", market: new Set(), sector: new Set(), index: new Set() };
  let companies = [];
  let map, markerLayer;

  function readHash() {
    const p = new URLSearchParams(location.hash.slice(1));
    state.q = p.get("q") || "";
    state.market = new Set(p.getAll("m"));
    state.sector = new Set(p.getAll("s"));
    state.index = new Set(p.getAll("i"));
  }

  function writeHash() {
    const p = new URLSearchParams();
    if (state.q) p.set("q", state.q);
    state.market.forEach((v) => p.append("m", v));
    state.sector.forEach((v) => p.append("s", v));
    state.index.forEach((v) => p.append("i", v));
    const h = p.toString();
    history.replaceState(null, "", h ? "#" + h : location.pathname + location.search);
  }

  // `skip`: sayımlar için o filtre grubunu yok say (faceted sayım)
  function matches(c, skip) {
    if (state.q && !c._search.includes(fold(state.q))) return false;
    if (skip !== "market" && state.market.size && !marketKeys(c).some((k) => state.market.has(k))) return false;
    if (skip !== "sector" && state.sector.size && !state.sector.has(sectorKey(c))) return false;
    if (skip !== "index" && state.index.size && !indexKeys(c).some((k) => state.index.has(k))) return false;
    return true;
  }

  // ---------- Filtre arayüzü ----------
  function optionHTML(group, value, label, extraClass = "") {
    return `<label class="opt ${extraClass}" data-value="${esc(value)}">
      <input type="checkbox" data-group="${group}" value="${esc(value)}">
      <span class="label">${esc(label)}</span><span class="n"></span></label>`;
  }

  function buildFilters() {
    // Pazar
    const markets = [...new Set(companies.flatMap((c) => c.market))].sort(trSort);
    $("#filter-market").innerHTML = markets.map((m) => optionHTML("market", m, titleCase(m))).join("")
      + (companies.some((c) => !c.market.length) ? optionHTML("market", NONE, "Pazar bilgisi yok") : "");

    // Sektör: ana sektör -> alt sektörler
    const tree = new Map();
    companies.forEach((c) => {
      if (!c.sector_main) return;
      if (!tree.has(c.sector_main)) tree.set(c.sector_main, new Set());
      tree.get(c.sector_main).add(c.sector_sub || "");
    });
    let html = "";
    [...tree.keys()].sort(trSort).forEach((main) => {
      const subs = [...tree.get(main)].sort(trSort);
      html += `<div class="group">
        <label class="opt group-title" data-main="${esc(main)}">
          <input type="checkbox" data-group="sector-main" value="${esc(main)}">
          <span class="label">${esc(titleCase(main))}</span><span class="n"></span></label>
        <div class="group-children">${subs.map((s) =>
          optionHTML("sector", main + SEP + s, s ? titleCase(s) : "(Alt sektör yok)")).join("")}</div></div>`;
    });
    if (companies.some((c) => !c.sector_main)) html += optionHTML("sector", NONE, "Sektör bilgisi yok");
    $("#filter-sector").innerHTML = html;

    // Endeks
    const indices = [...new Set(companies.flatMap((c) => c.indices))].sort(trSort);
    $("#filter-index").innerHTML = indices.map((i) => optionHTML("index", i, i)).join("")
      + (companies.some((c) => !c.indices.length) ? optionHTML("index", NONE, "Hiçbir endekste değil") : "");
  }

  function syncInputs() {
    $("#search").value = state.q;
    document.querySelectorAll('input[data-group="market"]').forEach((el) => { el.checked = state.market.has(el.value); });
    document.querySelectorAll('input[data-group="sector"]').forEach((el) => { el.checked = state.sector.has(el.value); });
    document.querySelectorAll('input[data-group="index"]').forEach((el) => { el.checked = state.index.has(el.value); });
    document.querySelectorAll('input[data-group="sector-main"]').forEach((el) => {
      const kids = [...el.closest(".group").querySelectorAll('input[data-group="sector"]')];
      const on = kids.filter((k) => k.checked).length;
      el.checked = on === kids.length;
      el.indeterminate = on > 0 && on < kids.length;
    });
  }

  function updateCounts() {
    const tally = (group, keysFn) => {
      const counts = new Map();
      companies.forEach((c) => {
        if (!matches(c, group)) return;
        keysFn(c).forEach((k) => counts.set(k, (counts.get(k) || 0) + 1));
      });
      return counts;
    };
    const setCounts = (container, counts) => {
      container.querySelectorAll(".opt[data-value]").forEach((el) => {
        const n = counts.get(el.dataset.value) || 0;
        el.querySelector(".n").textContent = n;
        el.classList.toggle("zero", n === 0);
      });
    };
    setCounts($("#filter-market"), tally("market", marketKeys));
    setCounts($("#filter-index"), tally("index", indexKeys));
    const sectorCounts = tally("sector", (c) => [sectorKey(c)]);
    setCounts($("#filter-sector"), sectorCounts);
    document.querySelectorAll(".group-title").forEach((el) => {
      const prefix = el.dataset.main + SEP;
      let n = 0;
      sectorCounts.forEach((v, k) => { if (k.startsWith(prefix)) n += v; });
      el.querySelector(".n").textContent = n;
      el.classList.toggle("zero", n === 0);
    });

    for (const g of ["market", "sector", "index"]) {
      document.querySelector(`[data-badge="${g}"]`).textContent = state[g].size || "";
    }
  }

  // ---------- Harita ----------
  // Varsayılan görünüm: Türkiye, ekran boyutu ne olursa olsun tam sığacak yakınlıkta
  let isDefaultView = false;
  function showTurkey() {
    map.fitBounds(TURKEY_BOUNDS, { padding: [10, 10], animate: false });
    isDefaultView = true;
  }

  // Zemin: karo sunucusu yok; Natural Earth sınırları (data/basemap.js) doğrudan çizilir.
  // Deniz rengi #map arka planıdır (style.css).
  const SHOW_PROVINCE_BORDERS = true;
  function drawBasemap() {
    const geo = window.BIST_BASEMAP;
    if (!geo) return;
    const renderer = L.canvas({ padding: 0.5 });
    const layer = (data, style) => L.geoJSON(data, { style, interactive: false, renderer }).addTo(map);
    layer(geo.countries, { fillColor: "#24272e", fillOpacity: 1, color: "#3a3f4a", weight: 0.8 });
    layer(geo.turkey, { fillColor: "#2e323b", fillOpacity: 1, stroke: false });
    if (SHOW_PROVINCE_BORDERS) {
      layer(geo.provinces, { fill: false, color: "#454b57", weight: 0.6 });
    }
    layer(geo.turkey, { fill: false, color: "#5a6170", weight: 1 });
    map.attributionControl.addAttribution('Sınırlar: <a href="https://www.naturalearthdata.com/">Natural Earth</a>');
  }

  function initMap() {
    // Gezinme sınırı Türkiye'den geniş: kıyıya yakın bir şirketin kartı açılınca harita
    // kartı sığdırmak için kayabilsin (dar sınırda kart ekranın dışında kalıyordu).
    map = L.map("map", { zoomControl: true, zoomSnap: 0.1, minZoom: 4, maxZoom: 13, maxBounds: [[28, 14], [50, 56]] });
    // Kart yüksekliği harita yüksekliğine göre sınırlanır (style.css: --map-h)
    const setMapHeight = () => document.documentElement.style.setProperty("--map-h", `${map.getSize().y}px`);
    setMapHeight();
    map.on("resize", setMapHeight);
    showTurkey();
    drawBasemap();
    markerLayer = L.layerGroup().addTo(map);
    // Kullanıcı haritayı oynatmadıysa pencere boyutu değişince yeniden sığdır
    map.on("dragstart zoomstart", () => { isDefaultView = false; });
    map.on("resize", () => { if (isDefaultView) showTurkey(); });
  }

  // GitHub'da bu şirket için önceden doldurulmuş bir issue formu açar.
  function issueLink(c) {
    const label = c.codes.join(", ") || c.name;
    const loc = c.lat != null
      ? `${c.lat}, ${c.lon} · ${PRECISION_LABEL[c.geo_precision] || c.geo_precision} · https://www.openstreetmap.org/?mlat=${c.lat}&mlon=${c.lon}#map=16/${c.lat}/${c.lon}`
      : "Haritada gösterilmiyor";
    const body = [
      `**Şirket:** ${c.name}`,
      `**Kod:** ${c.codes.join(", ") || "-"}`,
      `**KAP sayfası:** ${c.url}`,
      `**Merkez adresi:** ${c.address || "-"}`,
      `**Haritadaki il / ilçe:** ${[c.province, c.district].filter(Boolean).join(" / ") || "-"}`,
      `**Haritadaki konum:** ${loc}`,
      "",
      "### Ne yanlış?",
      "",
      "",
      "### Doğrusu ne olmalı? (Biliyorsanız kaynağıyla birlikte)",
      "",
    ].join("\n");
    return `${ISSUE_URL}?title=${encodeURIComponent(`Hatalı bilgi: ${label} – ${c.name}`)}&body=${encodeURIComponent(body)}`;
  }

  // X'te @urazdev'i etiketleyen, herkese açık bir gönderi taslağı açar.
  function xLink(c) {
    const label = c.codes.join(", ") || (c.name.length > 60 ? c.name.slice(0, 57) + "…" : c.name);
    const text = `@${X_HANDLE} BIST Atlas'ta ${label} için hatalı bilgi: `;
    return `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(SITE_URL)}`;
  }

  function popupHTML(c) {
    const row = (label, value) => (value ? `<dt>${label}</dt><dd>${value}</dd>` : "");
    const chips = (arr) => (arr.length ? `<div class="chips">${arr.map((x) => `<span class="chip">${esc(x)}</span>`).join("")}</div>` : "");
    const website = c.website
      ? `<a href="${esc(/^https?:\/\//i.test(c.website) ? c.website : "http://" + c.website)}" target="_blank" rel="noopener">${esc(c.website)}</a>`
      : "";
    const emails = c.email.map((e) => `<a href="mailto:${esc(e)}">${esc(e)}</a>`).join("<br>");
    const sector = [c.sector_main, c.sector_sub].filter(Boolean).map((s) => esc(titleCase(s))).join(" › ");
    const mapProvince = c.province ? esc(c.province) + (c.district ? ` / ${esc(titleCase(c.district))}` : "") : "";
    const listCity = c.city && c.city !== "-" ? c.city : "";
    const provinceDiffers = listCity && c.province && fold(listCity) !== fold(c.province);
    const gmaps = c.address
      ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(c.address)}`
      : null;

    return `
      <p class="pop-title">${esc(c.name)}</p>
      <div class="pop-codes">${c.codes.map((k) => `<span class="code">${esc(k)}</span>`).join("")}</div>
      <dl class="pop-grid">
        ${row("Merkez Adresi", esc(c.address))}
        ${row("Elektronik Posta Adresi", emails)}
        ${row("İnternet Adresi", website)}
        ${row("Şirketin Süresi", esc(c.duration))}
        ${row("Bağımsız Denetim Kuruluşu", esc(c.auditor))}
        ${row("Şirketin Dahil Olduğu Endeksler", chips(c.indices))}
        ${row("Şirketin Sektörü", sector)}
        ${row("Sermaye Piyasası Aracının İşlem Gördüğü Pazar", chips(c.market))}
        ${row("KAP listesindeki il", esc(titleCase(listCity)))}
        ${row("Merkez adresi ili", mapProvince)}
      </dl>
      ${provinceDiffers ? `<div class="note">KAP listesindeki il (${esc(titleCase(listCity))}) ile merkez adresinin ili (${esc(c.province)}) farklı. Harita merkez adresini gösterir.</div>` : ""}
      ${c.geo_precision && c.geo_precision !== "mahalle" ? `<div class="note">Konum: ${PRECISION_LABEL[c.geo_precision]}. Tam yer için Google Maps bağlantısını kullanın.</div>` : ""}
      <div class="pop-links">
        <a href="${esc(c.url)}" target="_blank" rel="noopener">KAP sayfası ↗</a>
        ${gmaps ? `<a href="${gmaps}" target="_blank" rel="noopener">Google Maps'te aç ↗</a>` : ""}
      </div>
      <div class="pop-report">
        <span>Hatalı bilgi mi var?</span>
        <a href="${esc(issueLink(c))}" target="_blank" rel="noopener">GitHub'da bildir ↗</a>
        <a href="${esc(xLink(c))}" target="_blank" rel="noopener">X'te bildir ↗</a>
      </div>`;
  }

  // Aynı koordinata düşen şirketleri (ör. aynı mahalle) üst üste binmesinler diye
  // o noktanın çevresine ayçiçeği sarmalı biçiminde dağıtır. İlk şirket tam noktada kalır.
  function spreadDuplicates(list) {
    const groups = new Map();
    list.forEach((c) => {
      const key = `${c.lat},${c.lon}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(c);
    });
    const STEP = 0.0011; // derece (~120 m)
    const GOLDEN = Math.PI * (3 - Math.sqrt(5));
    groups.forEach((g) => {
      g.forEach((c, i) => {
        const r = STEP * Math.sqrt(i);
        const a = i * GOLDEN;
        c._lat = c.lat + r * Math.sin(a);
        c._lon = c.lon + (r * Math.cos(a)) / Math.cos((c.lat * Math.PI) / 180);
      });
    });
  }

  function makeMarker(c) {
    const approx = c.geo_precision !== "mahalle";
    const m = L.marker([c._lat, c._lon], {
      icon: L.divIcon({ className: "", html: `<div class="dot${approx ? " approx" : ""}"></div>`, iconSize: [10, 10] }),
      title: `${c.codes.join(", ")} – ${c.name}`,
      keyboard: true,
    });
    m.bindPopup(() => popupHTML(c), { maxWidth: 380, autoPanPadding: [20, 20] });
    return m;
  }

  // ---------- Güncelleme ----------
  function render({ fit = false } = {}) {
    const visible = companies.filter((c) => matches(c));
    const mapped = visible.filter((c) => c._marker);
    markerLayer.clearLayers();
    mapped.forEach((c) => markerLayer.addLayer(c._marker));

    $("#count-shown").textContent = visible.length;
    $("#fab-count").textContent = `(${visible.length})`;

    const unmapped = visible.filter((c) => !c._marker);
    $("#unmapped-box").hidden = unmapped.length === 0;
    $("#unmapped-count").textContent = unmapped.length || "";
    $("#unmapped-list").innerHTML = unmapped.map((c) =>
      `<li><a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.codes.join(", ") || c.name)}</a> – ${esc(c.name)}</li>`).join("");

    updateCounts();
    syncInputs();
    writeHash();

    if (fit && mapped.length && visible.length < companies.length) {
      const b = L.latLngBounds(mapped.map((c) => [c.lat, c.lon]));
      map.fitBounds(b.pad(0.15), { maxZoom: 12 });
    } else if (fit) {
      showTurkey();
    }
  }

  function bindEvents() {
    const onSearch = debounce(() => { state.q = $("#search").value.trim(); render({ fit: true }); }, 250);
    $("#search").addEventListener("input", onSearch);

    document.querySelector("#sidebar").addEventListener("change", (e) => {
      const el = e.target;
      const group = el.dataset.group;
      if (!group) return;
      if (group === "sector-main") {
        el.closest(".group").querySelectorAll('input[data-group="sector"]').forEach((k) => {
          if (el.checked) state.sector.add(k.value); else state.sector.delete(k.value);
        });
      } else {
        if (el.checked) state[group].add(el.value); else state[group].delete(el.value);
      }
      render({ fit: true });
    });

    $("#index-search").addEventListener("input", (e) => {
      const q = fold(e.target.value);
      document.querySelectorAll("#filter-index .opt").forEach((el) => {
        el.hidden = q && !fold(el.textContent).includes(q);
      });
    });

    $("#reset").addEventListener("click", () => {
      state.q = "";
      state.market.clear(); state.sector.clear(); state.index.clear();
      render({ fit: true });
    });

    // Akordeon: bir filtre alanı açılınca diğerleri kapanır
    const panels = [...document.querySelectorAll("#sidebar details.filter")];
    panels.forEach((d) => d.addEventListener("toggle", () => {
      if (d.open) panels.forEach((o) => { if (o !== d) o.open = false; });
    }));

    // Sekmeler: Filtreler / Hakkında
    const tabs = [...document.querySelectorAll(".tab")];
    tabs.forEach((tab) => tab.addEventListener("click", () => {
      tabs.forEach((t) => {
        const on = t === tab;
        t.setAttribute("aria-selected", String(on));
        document.getElementById(t.getAttribute("aria-controls")).hidden = !on;
      });
    }));

    const sidebar = $("#sidebar");
    $("#open-sidebar").addEventListener("click", () => sidebar.classList.add("open"));
    $("#close-sidebar").addEventListener("click", () => sidebar.classList.remove("open"));
  }

  // ---------- Başlat ----------
  async function main() {
    initMap();
    try {
      let data = window.BIST_DATA;
      if (!data) {
        const res = await fetch(DATA_URL);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        data = await res.json();
      }
      companies = data.companies.map((c) => ({
        ...c,
        email: c.email || [], indices: c.indices || [], market: c.market || [], codes: c.codes || [],
        _search: fold(`${(c.codes || []).join(" ")} ${c.name}`),
      }));
      const located = companies.filter((c) => c.lat != null && c.lon != null);
      spreadDuplicates(located);
      located.forEach((c) => { c._marker = makeMarker(c); });
      $("#count-total").textContent = companies.length;
      if (data.scraped_at) {
        const date = new Date(data.scraped_at).toLocaleDateString("tr-TR", {
          day: "numeric", month: "long", year: "numeric",
        });
        $("#updated").textContent = `Veriler en son ${date} tarihinde güncellenmiştir.`;
      }
      buildFilters();
      readHash();
      bindEvents();
      render({ fit: Boolean(location.hash) });
    } catch (err) {
      $("#loading").textContent = "Veriler yüklenemedi: " + err.message;
      return;
    }
    $("#loading").hidden = true;
  }

  main();
})();
