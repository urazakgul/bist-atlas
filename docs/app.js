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
  // Error reporting
  const SITE_URL = "https://urazakgul.github.io/bist-atlas/";
  const ISSUE_URL = "https://github.com/urazakgul/bist-atlas/issues/new";
  const X_HANDLE = "urazdev";
  const THEME_KEY = "bist-atlas-theme";
  // Basemap spellings that differ from the Turkish province names used in the company data
  const PROVINCE_NAMES = {
    "Adiyaman": "Adıyaman", "Agri": "Ağrı", "Aydin": "Aydın", "Balikesir": "Balıkesir",
    "Çankiri": "Çankırı", "Diyarbakir": "Diyarbakır", "Elazig": "Elazığ", "Eskisehir": "Eskişehir",
    "Gümüshane": "Gümüşhane", "Iğdir": "Iğdır", "Istanbul": "İstanbul", "Izmir": "İzmir",
    "K. Maras": "Kahramanmaraş", "Kinkkale": "Kırıkkale", "Kirklareli": "Kırklareli", "Kirsehir": "Kırşehir",
    "Mugla": "Muğla", "Mus": "Muş", "Nevsehir": "Nevşehir", "Nigde": "Niğde", "Sanliurfa": "Şanlıurfa",
    "Sirnak": "Şırnak", "Tekirdag": "Tekirdağ", "Usak": "Uşak", "Zinguldak": "Zonguldak",
  };
  const provinceName = (feature) => {
    const name = feature.properties?.name || "";
    return PROVINCE_NAMES[name] || name;
  };

  // ---------- Helpers ----------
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

  // Storage can be blocked by the browser; the theme then just isn't remembered
  const storage = {
    get: (key) => { try { return localStorage.getItem(key); } catch { return null; } },
    set: (key, value) => { try { localStorage.setItem(key, value); } catch { /* ignore */ } },
  };
  const systemTheme = () => (window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");

  // ---------- State ----------
  const state = {
    q: "",
    province: "",
    market: new Set(),
    sector: new Set(),
    index: new Set(),
    choropleth: false,
    theme: storage.get(THEME_KEY) || systemTheme(),
  };

  let companies = [];
  let map, markerLayer;
  let countriesLayer, turkeyFillLayer, provincesLayer, turkeyOutlineLayer;
  let provinceCountMap = new Map();
  let provinceBaseTotal = 0; // companies matching every filter except the province one

  function applyTheme(theme) {
    state.theme = theme;
    document.documentElement.setAttribute("data-theme", theme);
    const isDark = theme === "dark";
    // SVG elements have no `hidden` property, so toggle the attribute
    $("#icon-sun").toggleAttribute("hidden", !isDark);
    $("#icon-moon").toggleAttribute("hidden", isDark);
    if (countriesLayer) restyleBasemap();
  }

  function readHash() {
    const p = new URLSearchParams(location.hash.slice(1));
    state.q = p.get("q") || "";
    state.province = p.get("p") || "";
    state.market = new Set(p.getAll("m"));
    state.sector = new Set(p.getAll("s"));
    state.index = new Set(p.getAll("i"));
  }

  function writeHash() {
    const p = new URLSearchParams();
    if (state.q) p.set("q", state.q);
    if (state.province) p.set("p", state.province);
    state.market.forEach((v) => p.append("m", v));
    state.sector.forEach((v) => p.append("s", v));
    state.index.forEach((v) => p.append("i", v));
    const h = p.toString();
    history.replaceState(null, "", h ? "#" + h : location.pathname + location.search);
  }

  // `skip`: ignore this filter group (used for faceted counts)
  function matches(c, skip) {
    if (state.q && !c._search.includes(fold(state.q))) return false;
    if (skip !== "province" && state.province && fold(c.province) !== fold(state.province)) return false;
    if (skip !== "market" && state.market.size && !marketKeys(c).some((k) => state.market.has(k))) return false;
    if (skip !== "sector" && state.sector.size && !state.sector.has(sectorKey(c))) return false;
    if (skip !== "index" && state.index.size && !indexKeys(c).some((k) => state.index.has(k))) return false;
    return true;
  }

  // ---------- Filter UI ----------
  function optionHTML(group, value, label, extraClass = "") {
    return `<label class="opt ${extraClass}" data-value="${esc(value)}">
      <input type="checkbox" data-group="${group}" value="${esc(value)}">
      <span class="label">${esc(label)}</span><span class="n"></span></label>`;
  }

  function buildFilters() {
    const markets = [...new Set(companies.flatMap((c) => c.market))].sort(trSort);
    $("#filter-market").innerHTML = markets.map((m) => optionHTML("market", m, titleCase(m))).join("")
      + (companies.some((c) => !c.market.length) ? optionHTML("market", NONE, "Pazar bilgisi yok") : "");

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

    // Active province banner
    const provBar = $("#active-province-bar");
    provBar.hidden = !state.province;
    if (state.province) $("#active-province-name").textContent = state.province;

    // Sync floating preset chips
    document.querySelectorAll(".preset-chip").forEach((btn) => {
      const preset = btn.dataset.preset;
      const isActive = preset === ""
        ? (state.index.size === 0 && state.market.size === 0 && state.sector.size === 0 && !state.province && !state.q)
        : (state.index.size === 1 && state.index.has(preset));
      btn.classList.toggle("active", isActive);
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

  // ---------- Analytics Dashboard ----------
  function renderAnalytics(visible) {
    const provCounts = new Map();
    const secCounts = new Map();
    visible.forEach((c) => {
      if (c.province) provCounts.set(c.province, (provCounts.get(c.province) || 0) + 1);
      if (c.sector_main) secCounts.set(c.sector_main, (secCounts.get(c.sector_main) || 0) + 1);
    });

    const topProvs = [...provCounts.entries()].sort((a, b) => b[1] - a[1]);
    const topSecs = [...secCounts.entries()].sort((a, b) => b[1] - a[1]);

    $("#kpi-shown").textContent = visible.length;
    $("#kpi-provinces").textContent = provCounts.size;
    const leaderShare = visible.length && topProvs.length
      ? `%${((topProvs[0][1] / visible.length) * 100).toFixed(1)}`
      : "%0";
    $("#kpi-top-share").textContent = leaderShare;

    const maxP = topProvs[0]?.[1] || 1;
    $("#chart-provinces").innerHTML = topProvs.slice(0, 10).map(([prov, n]) => {
      const pct = ((n / maxP) * 100).toFixed(1);
      const share = ((n / Math.max(1, visible.length)) * 100).toFixed(1);
      return `<div class="bar-row" data-jump-province="${esc(prov)}">
        <div class="bar-meta"><span class="bar-name">${esc(prov)}</span><span class="bar-val">${n} (%${share})</span></div>
        <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
      </div>`;
    }).join("") || `<div class="cmdk-empty">Eşleşen veri yok</div>`;

    const maxS = topSecs[0]?.[1] || 1;
    $("#chart-sectors").innerHTML = topSecs.slice(0, 8).map(([sec, n]) => {
      const pct = ((n / maxS) * 100).toFixed(1);
      return `<div class="bar-row" data-jump-sector="${esc(sec)}">
        <div class="bar-meta"><span class="bar-name">${esc(titleCase(sec))}</span><span class="bar-val">${n}</span></div>
        <div class="bar-track"><div class="bar-fill amber" style="width:${pct}%"></div></div>
      </div>`;
    }).join("") || `<div class="cmdk-empty">Eşleşen sektör yok</div>`;
  }

  // ---------- Map & Choropleth ----------
  // Default view: fit all of Turkey regardless of screen size
  let isDefaultView = false;
  function showTurkey() {
    // Not animated: an animated zoom fires "zoomstart" later and would clear isDefaultView
    map.fitBounds(TURKEY_BOUNDS, { padding: [20, 20], animate: false });
    isDefaultView = true;
  }

  function provinceStyle(feature) {
    const isDark = state.theme === "dark";
    const name = provinceName(feature);
    const count = provinceCountMap.get(fold(name)) || 0;
    const isSelected = state.province && fold(state.province) === fold(name);

    const baseFill = isDark ? "#172030" : "#eef2f7";
    const borderCol = isSelected
      ? (isDark ? "#38bdf8" : "#0284c7")
      : (isDark ? "rgba(148, 163, 184, 0.22)" : "rgba(15, 23, 42, 0.18)");

    if (!state.choropleth || count === 0) {
      return {
        fillColor: baseFill,
        fillOpacity: state.choropleth ? 0.45 : 0.0,
        color: borderCol,
        weight: isSelected ? 2.2 : 0.8,
      };
    }

    // Logarithmic intensity scale so Istanbul doesn't wash out Ankara/Izmir/Bursa/Kocaeli
    const maxLog = Math.log1p(Math.max(10, ...provinceCountMap.values()));
    const intensity = Math.min(1, Math.log1p(count) / maxLog);
    const fillColor = intensity > 0.78
      ? (isDark ? "#f59e0b" : "#d97706")
      : (isDark ? "#38bdf8" : "#0284c7");

    return {
      fillColor,
      fillOpacity: 0.12 + intensity * 0.46,
      color: borderCol,
      weight: isSelected ? 2.4 : 0.9,
    };
  }

  function restyleBasemap() {
    const isDark = state.theme === "dark";
    if (countriesLayer) {
      countriesLayer.setStyle({
        fillColor: isDark ? "#101520" : "#e5eaf2",
        fillOpacity: 1,
        color: isDark ? "#1e2738" : "#cbd5e1",
        weight: 0.8,
      });
    }
    if (turkeyFillLayer) {
      turkeyFillLayer.setStyle({
        fillColor: isDark ? "#182132" : "#f8fafc",
        fillOpacity: 1,
        stroke: false,
      });
    }
    if (provincesLayer) {
      provincesLayer.setStyle(provinceStyle);
    }
    if (turkeyOutlineLayer) {
      turkeyOutlineLayer.setStyle({
        fill: false,
        color: isDark ? "#3b4c68" : "#94a3b8",
        weight: 1.2,
      });
    }
  }

  // No tile server: Natural Earth borders (data/basemap.js) are drawn directly.
  // The sea is the #map background color (style.css).
  function drawBasemap() {
    const geo = window.BIST_BASEMAP;
    if (!geo) return;
    const renderer = L.canvas({ padding: 0.5 });

    countriesLayer = L.geoJSON(geo.countries, { interactive: false, renderer }).addTo(map);
    turkeyFillLayer = L.geoJSON(geo.turkey, { interactive: false, renderer }).addTo(map);

    const hoverEl = $("#province-hover");
    provincesLayer = L.geoJSON(geo.provinces, {
      style: provinceStyle,
      onEachFeature: (feature, layer) => {
        const provName = provinceName(feature);
        layer.on({
          // Hover and click-to-filter work only while the density layer is on
          mouseover: (e) => {
            if (!state.choropleth) return;
            const count = provinceCountMap.get(fold(provName)) || 0;
            const share = provinceBaseTotal ? ((count / provinceBaseTotal) * 100).toFixed(1) : "0.0";
            hoverEl.innerHTML = `${esc(provName)} · <strong>${count}</strong> şirket (%${share})`;
            hoverEl.hidden = false;
            e.target.setStyle({ weight: 2.0, color: state.theme === "dark" ? "#38bdf8" : "#0284c7" });
          },
          mouseout: (e) => {
            hoverEl.hidden = true;
            provincesLayer.resetStyle(e.target);
          },
          click: () => {
            // A click that dismisses a popup must not also filter by the province underneath
            if (!state.choropleth || clickClosesPopup) return;
            if (fold(state.province) === fold(provName)) {
              state.province = "";
              render({ fit: true });
            } else {
              state.province = provName;
              render({ fit: false });
              map.fitBounds(layer.getBounds().pad(0.22), { maxZoom: 10 });
            }
          },
        });
      },
    }).addTo(map);

    turkeyOutlineLayer = L.geoJSON(geo.turkey, { interactive: false, renderer }).addTo(map);
    restyleBasemap();
    map.attributionControl.addAttribution('Sınırlar: <a href="https://www.naturalearthdata.com/">Natural Earth</a>');
  }

  // Space the popup keeps free at the top, so it opens below the floating toolbar.
  // Leaflet keeps a reference to this point, so updating it applies to every popup.
  let popupPadding;
  function updateMapMetrics() {
    const hud = $(".map-hud-top");
    // On small screens the toolbar is hidden while a popup is open (style.css)
    const small = window.matchMedia("(max-width: 860px)").matches;
    popupPadding.y = small ? 20 : hud.offsetTop + hud.offsetHeight + 10;
    const root = document.documentElement.style;
    root.setProperty("--map-h", `${map.getSize().y}px`);
    root.setProperty("--popup-top", `${popupPadding.y}px`);
  }

  let clickClosesPopup = false;
  function initMap() {
    // Bounds are wider than Turkey so the map can pan to fit popups of companies near the edges.
    // The north bound is far out because tall, zoomed-out phone screens need that room above a marker.
    map = L.map("map", {
      zoomControl: true,
      zoomSnap: 0.1,
      minZoom: 4,
      maxZoom: 13,
      maxBounds: [[28, 14], [72, 56]],
    });
    // Popup height is capped by the map height (--map-h in style.css)
    popupPadding = L.point(20, 20);
    updateMapMetrics();
    map.on("resize", updateMapMetrics);
    // "preclick" runs before Leaflet closes the popup, "click" runs after
    let popupOpen = false;
    map.on("popupopen", () => { popupOpen = true; });
    map.on("popupclose", () => { popupOpen = false; });
    map.on("preclick", () => { clickClosesPopup = popupOpen; });
    showTurkey();
    drawBasemap();
    markerLayer = L.layerGroup().addTo(map);
    // Refit on resize unless the user has moved the map
    map.on("dragstart zoomstart", () => { isDefaultView = false; });
    map.on("resize", () => { if (isDefaultView) showTurkey(); });
  }

  // ---------- Popups & Markers ----------
  // Prefilled GitHub issue for this company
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

  // Public X post draft that mentions the author
  function xLink(c) {
    const label = c.codes.join(", ") || (c.name.length > 60 ? c.name.slice(0, 57) + "…" : c.name);
    const text = `@${X_HANDLE} BIST Atlas'ta ${label} için hatalı bilgi: `;
    return `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(SITE_URL)}`;
  }

  // KAP's website field is free text that may hold several addresses with various separators
  function websiteLinks(text) {
    const found = text.match(/(?:https?:\/\/|www\.)[^\s,;&]+/gi) || [text.trim()];
    return found
      .map((u) => `<a href="${esc(/^https?:\/\//i.test(u) ? u : "http://" + u)}" target="_blank" rel="noopener">${esc(u)}</a>`)
      .join("<br>");
  }

  function popupHTML(c) {
    const row = (label, value) => (value ? `<dt>${label}</dt><dd>${value}</dd>` : "");
    const chips = (arr) => (arr.length ? `<div class="chips">${arr.map((x) => `<span class="chip">${esc(x)}</span>`).join("")}</div>` : "");
    const website = c.website ? websiteLinks(c.website) : "";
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

  // Spread companies sharing a coordinate (e.g. same neighborhood) in a sunflower spiral
  // so they don't overlap. The first one stays on the exact point.
  function spreadDuplicates(list) {
    const groups = new Map();
    list.forEach((c) => {
      const key = `${c.lat},${c.lon}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(c);
    });
    const STEP = 0.0011; // degrees (~120 m)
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
    m.bindPopup(() => popupHTML(c), {
      maxWidth: 360,
      autoPanPaddingTopLeft: popupPadding,
      autoPanPaddingBottomRight: [20, 20],
    });
    return m;
  }

  // ---------- Render ----------
  function render({ fit = false } = {}) {
    const visible = companies.filter((c) => matches(c));
    const mapped = visible.filter((c) => c._marker);

    // Update choropleth counts from currently filtered companies (ignoring province lock so map stays informative)
    const choroBase = companies.filter((c) => matches(c, "province"));
    provinceBaseTotal = choroBase.length;
    provinceCountMap = new Map();
    choroBase.forEach((c) => {
      if (!c.province) return;
      const k = fold(c.province);
      provinceCountMap.set(k, (provinceCountMap.get(k) || 0) + 1);
    });
    if (provincesLayer) provincesLayer.setStyle(provinceStyle);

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
    renderAnalytics(visible);
    syncInputs();
    writeHash();

    if (fit && mapped.length && visible.length < companies.length) {
      const b = L.latLngBounds(mapped.map((c) => [c.lat, c.lon]));
      map.fitBounds(b.pad(0.16), { maxZoom: 12 });
    } else if (fit) {
      showTurkey();
    }
  }

  // ---------- Cmd+K Spotlight Command Palette ----------
  let cmdkMatches = [];
  let cmdkActive = 0;

  function openCmdK() {
    $("#cmdk-backdrop").hidden = false;
    const inp = $("#cmdk-input");
    inp.value = "";
    renderCmdKResults("");
    setTimeout(() => inp.focus(), 10);
  }
  function closeCmdK() {
    $("#cmdk-backdrop").hidden = true;
  }

  function renderCmdKResults(rawQ) {
    const q = fold(rawQ.trim());
    if (!q) {
      cmdkMatches = companies.filter((c) => c._marker && c.indices.includes("BIST 30")).slice(0, 12);
    } else {
      cmdkMatches = companies
        .filter((c) => c._search.includes(q) || fold(c.province).includes(q))
        .sort((a, b) => {
          const aCode = fold(a.codes.join(" ")).startsWith(q) ? 0 : 1;
          const bCode = fold(b.codes.join(" ")).startsWith(q) ? 0 : 1;
          return aCode - bCode;
        })
        .slice(0, 18);
    }
    cmdkActive = 0;
    const list = $("#cmdk-results");
    if (!cmdkMatches.length) {
      list.innerHTML = `<li class="cmdk-empty">Eşleşen şirket bulunamadı.</li>`;
      $("#cmdk-meta").textContent = "0 sonuç";
      return;
    }
    list.innerHTML = cmdkMatches.map((c, idx) => `
      <li class="cmdk-item ${idx === 0 ? "active" : ""}" data-cmdk-idx="${idx}" role="option">
        <div class="cmdk-item-main">
          <span class="cmdk-item-name">${esc(c.name)}</span>
          <span class="cmdk-item-sub">${esc([c.province, c.district].filter(Boolean).join(" / ") || "Konum yok")} · ${esc(titleCase(c.sector_main || ""))}</span>
        </div>
        <span class="cmdk-item-code">${esc(c.codes[0] || "KAP")}</span>
      </li>`).join("");
    $("#cmdk-meta").textContent = q ? `${cmdkMatches.length} sonuç` : "BIST 30 öne çıkanlar";
  }

  function selectCmdKItem(idx) {
    const c = cmdkMatches[idx];
    if (!c) return;
    closeCmdK();
    if (!c._marker) {
      window.open(c.url, "_blank", "noopener");
      return;
    }
    // Ensure marker is visible even if filtered out
    if (!markerLayer.hasLayer(c._marker)) {
      state.q = ""; state.province = ""; state.market.clear(); state.sector.clear(); state.index.clear();
      render({ fit: false });
    }
    map.once("moveend", () => c._marker.openPopup());
    map.flyTo([c._lat, c._lon], 12, { duration: 0.75 });
  }

  // ---------- Events ----------
  function bindEvents() {
    const onSearch = debounce(() => { state.q = $("#search").value.trim(); render({ fit: true }); }, 220);
    $("#search").addEventListener("input", onSearch);

    $("#sidebar").addEventListener("change", (e) => {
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
      state.q = ""; state.province = "";
      state.market.clear(); state.sector.clear(); state.index.clear();
      render({ fit: true });
    });

    $("#clear-province").addEventListener("click", () => {
      state.province = "";
      render({ fit: true });
    });

    // Analytics click-to-filter
    $("#panel-analytics").addEventListener("click", (e) => {
      const pRow = e.target.closest("[data-jump-province]");
      if (pRow) {
        const prov = pRow.dataset.jumpProvince;
        state.province = fold(state.province) === fold(prov) ? "" : prov;
        render({ fit: true });
        return;
      }
      const sRow = e.target.closest("[data-jump-sector]");
      if (sRow) {
        const main = sRow.dataset.jumpSector;
        const kids = [...document.querySelectorAll(`.group-title[data-main="${CSS.escape(main)}"]`)]
          .flatMap((el) => [...el.closest(".group").querySelectorAll('input[data-group="sector"]')]);
        const allOn = kids.every((k) => state.sector.has(k.value));
        kids.forEach((k) => { if (allOn) state.sector.delete(k.value); else state.sector.add(k.value); });
        render({ fit: true });
      }
    });

    // Floating Preset Chips
    $("#preset-chips").addEventListener("click", (e) => {
      const btn = e.target.closest(".preset-chip");
      if (!btn) return;
      const preset = btn.dataset.preset;
      state.index.clear();
      if (!preset) {
        state.q = ""; state.province = ""; state.market.clear(); state.sector.clear();
      } else {
        state.index.add(preset);
      }
      render({ fit: true });
    });

    // Floating HUD Buttons
    $("#btn-cmdk").addEventListener("click", openCmdK);
    $("#btn-fit").addEventListener("click", showTurkey);
    $("#btn-choropleth").addEventListener("click", () => {
      state.choropleth = !state.choropleth;
      const btn = $("#btn-choropleth");
      btn.classList.toggle("active", state.choropleth);
      btn.setAttribute("aria-pressed", String(state.choropleth));
      $("#legend-heat").hidden = !state.choropleth;
      $(".map-wrap").classList.toggle("heat-on", state.choropleth);
      if (!state.choropleth) $("#province-hover").hidden = true;
      if (provincesLayer) provincesLayer.setStyle(provinceStyle);
    });
    // Only an explicit choice is saved; until then the system theme is used
    $("#btn-theme").addEventListener("click", () => {
      applyTheme(state.theme === "dark" ? "light" : "dark");
      storage.set(THEME_KEY, state.theme);
    });

    // Cmd+K Palette Controls
    $("#cmdk-backdrop").addEventListener("click", (e) => {
      if (e.target.id === "cmdk-backdrop") closeCmdK();
      const item = e.target.closest(".cmdk-item");
      if (item) selectCmdKItem(Number(item.dataset.cmdkIdx));
    });
    $("#cmdk-input").addEventListener("input", (e) => renderCmdKResults(e.target.value));
    $("#cmdk-input").addEventListener("keydown", (e) => {
      if (e.key === "Escape") { closeCmdK(); return; }
      if (!cmdkMatches.length) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        cmdkActive = (cmdkActive + 1) % cmdkMatches.length;
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        cmdkActive = (cmdkActive - 1 + cmdkMatches.length) % cmdkMatches.length;
      } else if (e.key === "Enter") {
        e.preventDefault();
        selectCmdKItem(cmdkActive);
        return;
      }
      document.querySelectorAll(".cmdk-item").forEach((el, i) => {
        el.classList.toggle("active", i === cmdkActive);
        if (i === cmdkActive) el.scrollIntoView({ block: "nearest" });
      });
    });

    document.addEventListener("keydown", (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if ($("#cmdk-backdrop").hidden) openCmdK(); else closeCmdK();
      } else if (e.key === "/" && !["INPUT", "TEXTAREA"].includes(document.activeElement?.tagName)) {
        e.preventDefault();
        openCmdK();
      } else if (e.key === "Escape" && !$("#cmdk-backdrop").hidden) {
        closeCmdK();
      }
    });

    // Accordion (opening one filter closes the others) & tabs
    const panels = [...document.querySelectorAll("#sidebar details.filter")];
    panels.forEach((d) => d.addEventListener("toggle", () => {
      if (d.open) panels.forEach((o) => { if (o !== d) o.open = false; });
    }));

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

  // ---------- Init ----------
  async function main() {
    applyTheme(state.theme);
    // Show the shortcut that matches the user's platform
    if (!/Mac|iPhone|iPad/.test(navigator.platform)) {
      document.querySelectorAll(".shortcut").forEach((el) => { el.textContent = "Ctrl K"; });
    }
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
      $("#company-pill").textContent = `${companies.length} ŞİRKET`;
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
