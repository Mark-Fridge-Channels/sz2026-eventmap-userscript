// ==UserScript==
// @name         SUPERZOO 2026 EventMap 标注 + 展台路径规划
// @namespace    local.sz2026.eventmap
// @version      2.0.0
// @description  批量标注 My Exhibitors；搜索展台并在地图上规划两点步行路径
// @author       markbai
// @match        https://s23.a2zinc.net/clients/WPA/SZ2026/Public/EventMap.aspx*
// @match        https://*.a2zinc.net/clients/WPA/SZ2026/Public/EventMap.aspx*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=a2zinc.net
// @run-at       document-idle
// @grant        none
// ==/UserScript==

/**
 * 功能
 * ----
 * 1) 自动批量同步 My Exhibitors（Tracker API，勿只改 cookie）
 * 2) 页面悬浮搜索框：搜展位号 / 公司名
 * 3) 第一次选中 = 起点；再次选中 = 终点并画路径（通道绕行 A*）
 * 4) 也可点「设为起点 / 设为终点」手动指定
 *
 * 控制台：
 *   SZ2026Annotate.run()
 *   SZ2026Route.search('Churu')
 *   SZ2026Route.clear()
 */
(function () {
  'use strict';

  const win = window;

  // ========== 配置 ==========
  const IDS = [
    189419, 192162, 189593, 189244, 189935, 190349, 191238, 189312, 192274, 189252,
    189898, 191284, 189283, 189299, 189339, 189654, 189277, 189727, 189665, 189445,
    190278, 192280, 189279, 190379, 189282, 189852, 189920, 189315, 192232, 191862,
    189262, 191242, 189265, 190214, 189379, 189725, 189592, 192065, 189359, 192311,
    191939, 192138, 189368, 190184, 190279, 189321, 189294, 190238, 189933, 189238,
    191630, 189249, 189909, 189342, 189242, 190260, 189306, 189286, 189790, 189309,
    189411, 189394, 192132, 190227, 191573, 189928, 189745, 189381, 189273, 191797,
    191669, 189232, 189951, 189328, 191593, 189911, 189865, 192082, 191339, 191872,
    189843, 191026, 189825, 191705, 190250, 192109, 190449, 190265, 190550, 189329,
    189827, 189389, 189248, 189336, 191799, 191676, 191522, 189338, 191926, 189632,
    189926, 191774, 189612, 189653, 191564, 192312, 189826, 190425, 191859, 190575,
    189831, 190111, 189365, 190580, 190619, 190574, 191971, 192228, 189744, 190595,
    191743, 192382, 192001, 191514, 192140, 191542, 192291, 192297
  ];

  const STORAGE_KEY = 'sz2026_expoplan_booth_ids';
  const AUTO_ANNOTATE = true;
  const CONCURRENCY = 6;
  const READY_TIMEOUT_MS = 90000;
  const POST_READY_DELAY_MS = 1500;
  const GRID_CELL = 0.55;
  const BOOTH_SHRINK = 0.1; // 展位 AABB 内缩，避免把通道堵死

  // ========== 通用 ==========
  let annotateRunning = false;
  let gridCache = null;
  let routeLayer = null;
  let fromMarker = null;
  let toMarker = null;
  let fromBooth = null;
  let toBooth = null;
  let catalog = []; // {boothId, name, label, search}

  function log(...args) {
    console.log('%c[SZ2026]', 'color:#0a7;font-weight:bold', ...args);
  }

  function toast(msg, ms) {
    try {
      let el = document.getElementById('sz2026-annotate-toast');
      if (!el) {
        el = document.createElement('div');
        el.id = 'sz2026-annotate-toast';
        el.style.cssText = [
          'position:fixed', 'z-index:2147483646', 'left:50%', 'bottom:24px',
          'transform:translateX(-50%)', 'max-width:min(92vw,560px)',
          'padding:10px 14px', 'border-radius:8px', 'background:rgba(20,24,28,.92)',
          'color:#fff', 'font:13px/1.4 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif',
          'box-shadow:0 8px 24px rgba(0,0,0,.28)', 'pointer-events:none'
        ].join(';');
        document.documentElement.appendChild(el);
      }
      el.textContent = msg;
      el.style.display = 'block';
      clearTimeout(el._t);
      el._t = setTimeout(() => { el.style.display = 'none'; }, ms || 4500);
    } catch (_) {}
  }

  function waitFor(predicate, timeoutMs) {
    return new Promise((resolve, reject) => {
      const t0 = Date.now();
      const tick = () => {
        try { if (predicate()) return resolve(true); } catch (_) {}
        if (Date.now() - t0 > timeoutMs) return reject(new Error('Timed out waiting for EventMap'));
        setTimeout(tick, 250);
      };
      tick();
    });
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function uniqIds(list) {
    return [...new Set(list.map(Number).filter((n) => n > 0))];
  }

  function $jq() {
    return win.jQuery || win.$ || window.jQuery || window.$;
  }

  // ========== 标注（原功能） ==========
  function mapGet(url, data) {
    return new Promise((resolve, reject) => {
      const jq = $jq();
      if (!jq || !jq.ajax) return reject(new Error('jQuery not found'));
      jq.ajax({
        url, dataType: 'jsonp', data, timeout: 20000,
        success: (json) => resolve(json),
        error: (err) => reject(err || new Error('jsonp failed'))
      });
    });
  }

  async function runPool(items, limit, worker) {
    let i = 0, ok = 0, fail = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const item = items[i++];
        try { await worker(item); ok++; }
        catch (e) { fail++; console.warn('[SZ2026] fail', item, e); }
      }
    });
    await Promise.all(runners);
    return { ok, fail };
  }

  function getExpoPlanFromServer() {
    return new Promise((resolve, reject) => {
      const a = win.a2zAnalytics;
      if (!a || !a.getExpoPlanNotAuthenticated) {
        return reject(new Error('a2zAnalytics missing'));
      }
      let done = false;
      a.getExpoPlanNotAuthenticated(
        win.strRootApplicationID, win.intRootContactID, win.intRootEventID,
        (data) => { if (!done) { done = true; resolve(String(data || '')); } }
      );
      setTimeout(() => { if (!done) { done = true; reject(new Error('getExpoPlan timeout')); } }, 20000);
    });
  }

  async function addBoothToTracker(boothId) {
    await mapGet(win.strRootTrackerUrl + '/AddToExpoPlan', {
      ApplicationID: JSON.stringify(win.strRootApplicationID),
      ApplicationName: JSON.stringify(win.strRootApplicationName),
      CompanyID: JSON.stringify(0),
      EventID: JSON.stringify(win.intRootEventID),
      BoothID: JSON.stringify(boothId),
      Referrer: JSON.stringify('')
    });
  }

  function highlightOnMap(ids) {
    if (win.eventMap && typeof win.eventMap.highlightSearchResult === 'function') {
      win.eventMap.highlightSearchResult(ids);
      return true;
    }
    return false;
  }

  function rebuildCookieFromServerList(csv) {
    if (typeof win.eraseCookie === 'function') win.eraseCookie('ExpoPlan');
    if (typeof win.createCookie !== 'function') return;
    const parts = String(csv || '').split(',').map((s) => s.trim()).filter(Boolean);
    win.createCookie('ExpoPlan', parts.join(','), 30);
  }

  function triggerOfficialMyExhibitorsRefresh() {
    try { document.querySelector('.abtn-MyExhibitors')?.click(); } catch (_) {}
    try { win.dispatchEvent(new Event('focus')); } catch (_) {}
  }

  async function runAnnotate(customIds) {
    if (annotateRunning) return;
    annotateRunning = true;
    try {
      const ids = uniqIds(customIds && customIds.length ? customIds : IDS);
      try { win.localStorage.setItem(STORAGE_KEY, JSON.stringify(ids)); } catch (_) {}
      toast(`标注准备：${ids.length} 个展位`);
      await waitFor(
        () => win.eventMap && win.a2zAnalytics && win.strRootTrackerUrl && win.strRootApplicationID && $jq(),
        READY_TIMEOUT_MS
      );
      await sleep(POST_READY_DELAY_MS);
      highlightOnMap(ids);

      let existing = [];
      try {
        existing = (await getExpoPlanFromServer()).split(',').map(Number).filter((n) => n > 0);
      } catch (e) { console.warn(e); }
      const have = new Set(existing);
      const missing = ids.filter((id) => !have.has(id));
      if (missing.length) {
        toast(`写入 Tracker：${missing.length}`);
        await runPool(missing, CONCURRENCY, (id) => addBoothToTracker(id));
      }
      const finalCsv = await getExpoPlanFromServer();
      rebuildCookieFromServerList(finalCsv);
      const finalIds = finalCsv.split(',').map(Number).filter((n) => n > 0);
      highlightOnMap(finalIds.length ? finalIds : ids);
      triggerOfficialMyExhibitorsRefresh();
      toast(`标注完成：服务端 ${finalIds.length} 个`);
      return finalCsv;
    } finally {
      annotateRunning = false;
    }
  }

  // ========== 目录 / 几何 ==========
  function buildCatalog() {
    const rows = [...document.querySelectorAll('.listTableBody tr[data-boothid]')];
    const map = new Map();
    for (const tr of rows) {
      const boothId = Number(tr.getAttribute('data-boothid'));
      if (!boothId) continue;
      const name = (tr.querySelector('td.companyName')?.textContent || '').trim().replace(/\s+/g, ' ');
      const label = (tr.querySelector('td.boothLabel')?.textContent || '').trim().replace(/\s+/g, ' ');
      const search = `${name} ${label} ${boothId}`.toLowerCase();
      map.set(boothId, { boothId, name, label, search });
    }
    // 补充 popup 里有名字但列表缺的
    const boothLayer = getBoothLayer();
    if (boothLayer) {
      for (const b of boothLayer.getLayers()) {
        if (!b.boothId) continue;
        if (map.has(b.boothId)) continue;
        const content = String(b._popup?._content || '');
        const mLabel = content.match(/Booth:\s*([^<]+)/i);
        const lines = content.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '\n').split('\n').map((s) => s.trim()).filter(Boolean);
        const name = lines.find((l) => !/^Booth:/i.test(l) && !/^Size:/i.test(l)) || '';
        const label = (mLabel && mLabel[1].trim()) || String(b.boothId);
        map.set(b.boothId, {
          boothId: b.boothId,
          name,
          label,
          search: `${name} ${label} ${b.boothId}`.toLowerCase()
        });
      }
    }
    catalog = [...map.values()];
    log(`catalog: ${catalog.length} exhibitors`);
    return catalog;
  }

  function getBoothLayer() {
    if (!win.mapGlobal) return null;
    let boothLayer = null;
    win.mapGlobal.eachLayer((l) => {
      if (l.getLayers && l.getLayers().length > 500) boothLayer = l;
    });
    return boothLayer;
  }

  function getBoothGeometry(boothId) {
    const boothLayer = getBoothLayer();
    if (!boothLayer) return null;
    const poly = boothLayer.getLayers().find((b) => Number(b.boothId) === Number(boothId));
    if (!poly || !poly.getBounds) return null;
    const bb = poly.getBounds();
    const c = bb.getCenter();
    const meta = catalog.find((x) => x.boothId === Number(boothId)) || {};
    return {
      boothId: Number(boothId),
      name: meta.name || '',
      label: meta.label || String(boothId),
      lat: c.lat,
      lng: c.lng,
      n: bb.getNorth(),
      s: bb.getSouth(),
      e: bb.getEast(),
      w: bb.getWest(),
      poly
    };
  }

  function searchCatalog(q, limit) {
    const query = String(q || '').trim().toLowerCase();
    if (!query) return [];
    const lim = limit || 12;
    const scored = [];
    for (const item of catalog) {
      if (!item.search.includes(query)) continue;
      let score = 100;
      if (item.label.toLowerCase() === query) score = 0;
      else if (item.label.toLowerCase().startsWith(query)) score = 1;
      else if (String(item.boothId) === query) score = 0;
      else if (item.name.toLowerCase().startsWith(query)) score = 2;
      else if (item.label.toLowerCase().includes(query)) score = 3;
      else score = 5;
      scored.push({ score, item });
    }
    scored.sort((a, b) => a.score - b.score || a.item.name.localeCompare(b.item.name));
    return scored.slice(0, lim).map((x) => x.item);
  }

  // ========== A* 网格 ==========
  function buildGrid() {
    const boothLayer = getBoothLayer();
    if (!boothLayer) throw new Error('booth layer missing');
    const boxes = [];
    let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
    for (const b of boothLayer.getLayers()) {
      if (!b.boothId || !b.getBounds) continue;
      const bb = b.getBounds();
      const box = {
        id: b.boothId,
        n: bb.getNorth(), s: bb.getSouth(), e: bb.getEast(), w: bb.getWest(),
        lat: bb.getCenter().lat, lng: bb.getCenter().lng
      };
      boxes.push(box);
      minLat = Math.min(minLat, box.s);
      maxLat = Math.max(maxLat, box.n);
      minLng = Math.min(minLng, box.w);
      maxLng = Math.max(maxLng, box.e);
    }
    const pad = 2;
    minLat -= pad; maxLat += pad; minLng -= pad; maxLng += pad;
    const CELL = GRID_CELL;
    const cols = Math.ceil((maxLng - minLng) / CELL);
    const rows = Math.ceil((maxLat - minLat) / CELL);
    const blocked = new Uint8Array(cols * rows);
    const shrink = BOOTH_SHRINK;
    for (const b of boxes) {
      const c0 = Math.max(0, Math.floor((b.w + shrink - minLng) / CELL));
      const c1 = Math.min(cols - 1, Math.floor((b.e - shrink - minLng) / CELL));
      const r0 = Math.max(0, Math.floor((b.s + shrink - minLat) / CELL));
      const r1 = Math.min(rows - 1, Math.floor((b.n - shrink - minLat) / CELL));
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) blocked[r * cols + c] = 1;
      }
    }
    gridCache = { boxes, minLat, maxLat, minLng, maxLng, CELL, cols, rows, blocked };
    log(`grid ${rows}x${cols}, blocked=${blocked.reduce((a, b) => a + b, 0)}`);
    return gridCache;
  }

  function ensureGrid() {
    if (!gridCache) buildGrid();
    return gridCache;
  }

  function nearestWalkable(lat, lng) {
    const g = ensureGrid();
    const { cols, rows, blocked, CELL, minLat, minLng } = g;
    let c = Math.max(0, Math.min(cols - 1, Math.round((lng - minLng) / CELL)));
    let r = Math.max(0, Math.min(rows - 1, Math.round((lat - minLat) / CELL)));
    const at = (rr, cc) => blocked[rr * cols + cc];
    if (!at(r, c)) return [r, c];
    for (let rad = 1; rad < 100; rad++) {
      for (let dr = -rad; dr <= rad; dr++) {
        for (let dc = -rad; dc <= rad; dc++) {
          if (Math.max(Math.abs(dr), Math.abs(dc)) !== rad) continue;
          const rr = r + dr, cc = c + dc;
          if (rr < 0 || cc < 0 || rr >= rows || cc >= cols) continue;
          if (!at(rr, cc)) return [rr, cc];
        }
      }
    }
    return [r, c];
  }

  function cellToLatLng(r, c) {
    const g = ensureGrid();
    return [g.minLat + (r + 0.5) * g.CELL, g.minLng + (c + 0.5) * g.CELL];
  }

  function astar(startRC, goalRC) {
    const g = ensureGrid();
    const { cols, rows, blocked } = g;
    const idx = (r, c) => r * cols + c;
    const start = idx(startRC[0], startRC[1]);
    const goal = idx(goalRC[0], goalRC[1]);
    const gScore = new Float64Array(cols * rows);
    gScore.fill(Infinity);
    const came = new Int32Array(cols * rows);
    came.fill(-1);
    const openF = new Float64Array(cols * rows);
    openF.fill(Infinity);
    const inOpen = new Uint8Array(cols * rows);
    const heap = []; // binary heap of node indices

    const h = (r, c) => Math.hypot(r - goalRC[0], c - goalRC[1]);
    const heapPush = (k) => {
      heap.push(k);
      let i = heap.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (openF[heap[p]] <= openF[heap[i]]) break;
        const t = heap[p]; heap[p] = heap[i]; heap[i] = t;
        i = p;
      }
    };
    const heapPop = () => {
      const top = heap[0];
      const last = heap.pop();
      if (!heap.length) return top;
      heap[0] = last;
      let i = 0;
      for (;;) {
        let l = i * 2 + 1, r = l + 1, s = i;
        if (l < heap.length && openF[heap[l]] < openF[heap[s]]) s = l;
        if (r < heap.length && openF[heap[r]] < openF[heap[s]]) s = r;
        if (s === i) break;
        const t = heap[s]; heap[s] = heap[i]; heap[i] = t;
        i = s;
      }
      return top;
    };

    gScore[start] = 0;
    openF[start] = h(startRC[0], startRC[1]);
    inOpen[start] = 1;
    heapPush(start);

    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
    let found = false;
    let steps = 0;
    const maxSteps = cols * rows;

    while (heap.length && steps < maxSteps) {
      steps++;
      const cur = heapPop();
      inOpen[cur] = 0;
      if (cur === goal) { found = true; break; }
      if (openF[cur] === Infinity) continue;
      const r = (cur / cols) | 0;
      const c = cur % cols;
      for (const [dr, dc] of dirs) {
        const rr = r + dr, cc = c + dc;
        if (rr < 0 || cc < 0 || rr >= rows || cc >= cols) continue;
        const k2 = idx(rr, cc);
        const isTerm = k2 === goal || k2 === start;
        if (blocked[k2] && !isTerm) continue;
        if (dr && dc) {
          if ((blocked[idx(r + dr, c)] && idx(r + dr, c) !== goal && idx(r + dr, c) !== start) ||
              (blocked[idx(r, c + dc)] && idx(r, c + dc) !== goal && idx(r, c + dc) !== start)) continue;
        }
        const tent = gScore[cur] + Math.hypot(dr, dc);
        if (tent < gScore[k2]) {
          came[k2] = cur;
          gScore[k2] = tent;
          openF[k2] = tent + h(rr, cc);
          if (!inOpen[k2]) {
            inOpen[k2] = 1;
            heapPush(k2);
          } else {
            heapPush(k2); // lazy heap
          }
        }
      }
    }

    if (!found) return null;
    const path = [];
    let cur = goal;
    while (cur !== -1) {
      const r = (cur / cols) | 0;
      const c = cur % cols;
      path.push(cellToLatLng(r, c));
      if (cur === start) break;
      cur = came[cur];
    }
    path.reverse();
    return path;
  }

  function simplifyPath(path, epsilon) {
    if (path.length <= 2) return path;
    const eps = epsilon || 0.8;
    const sq = (a, b) => {
      const dx = a[0] - b[0], dy = a[1] - b[1];
      return dx * dx + dy * dy;
    };
    const distSeg = (p, a, b) => {
      const dx = b[0] - a[0], dy = b[1] - a[1];
      if (dx === 0 && dy === 0) return Math.sqrt(sq(p, a));
      let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy);
      t = Math.max(0, Math.min(1, t));
      return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
    };
    const rdp = (pts) => {
      let maxD = 0, idx = 0;
      const end = pts.length - 1;
      for (let i = 1; i < end; i++) {
        const d = distSeg(pts[i], pts[0], pts[end]);
        if (d > maxD) { maxD = d; idx = i; }
      }
      if (maxD > eps) {
        const left = rdp(pts.slice(0, idx + 1));
        const right = rdp(pts.slice(idx));
        return left.slice(0, -1).concat(right);
      }
      return [pts[0], pts[end]];
    };
    return rdp(path);
  }

  function pathStats(path) {
    let dist = 0;
    for (let i = 1; i < path.length; i++) {
      dist += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
    }
    // 地图单位无真实米制；给出相对步数/转向提示
    const turns = [];
    for (let i = 1; i < path.length - 1; i++) {
      const a = path[i - 1], b = path[i], c = path[i + 1];
      const dx1 = b[1] - a[1], dy1 = b[0] - a[0];
      const dx2 = c[1] - b[1], dy2 = c[0] - b[0];
      const cross = dx1 * dy2 - dy1 * dx2;
      const dot = dx1 * dx2 + dy1 * dy2;
      if (Math.abs(cross) > 0.15 && dot < 0.5 * Math.hypot(dx1, dy1) * Math.hypot(dx2, dy2)) {
        turns.push(cross > 0 ? '左转' : '右转');
      }
    }
    return { dist, turns: turns.length, hint: turns.slice(0, 6).join(' → ') || '大致直行/沿通道' };
  }

  function clearRoute() {
    if (routeLayer && win.mapGlobal) {
      try { win.mapGlobal.removeLayer(routeLayer); } catch (_) {}
    }
    if (fromMarker && win.mapGlobal) {
      try { win.mapGlobal.removeLayer(fromMarker); } catch (_) {}
    }
    if (toMarker && win.mapGlobal) {
      try { win.mapGlobal.removeLayer(toMarker); } catch (_) {}
    }
    routeLayer = fromMarker = toMarker = null;
  }

  function makeDivIcon(letter, color) {
    return win.L.divIcon({
      className: 'sz2026-route-marker',
      html: `<div style="
        width:28px;height:28px;border-radius:50%;
        background:${color};color:#fff;font:700 14px/28px sans-serif;
        text-align:center;box-shadow:0 2px 8px rgba(0,0,0,.35);
        border:2px solid #fff;">${letter}</div>`,
      iconSize: [28, 28],
      iconAnchor: [14, 14]
    });
  }

  function drawRoute(fromGeo, toGeo, path) {
    clearRoute();
    const L = win.L;
    const map = win.mapGlobal;
    const simplified = simplifyPath(path, 0.7);
    // 路径两端接到展位中心
    const full = [[fromGeo.lat, fromGeo.lng], ...simplified, [toGeo.lat, toGeo.lng]];
    routeLayer = L.polyline(full, {
      color: '#e11d48',
      weight: 5,
      opacity: 0.92,
      lineJoin: 'round',
      lineCap: 'round'
    }).addTo(map);
    fromMarker = L.marker([fromGeo.lat, fromGeo.lng], { icon: makeDivIcon('起', '#2563eb'), zIndexOffset: 1000 }).addTo(map);
    toMarker = L.marker([toGeo.lat, toGeo.lng], { icon: makeDivIcon('终', '#e11d48'), zIndexOffset: 1000 }).addTo(map);
    try {
      map.fitBounds(routeLayer.getBounds().pad(0.25));
    } catch (_) {}
    return pathStats(full);
  }

  function focusBooth(geo) {
    if (!geo) return;
    try {
      if (win.eventMap && win.eventMap.highlightSearchResult) {
        win.eventMap.highlightSearchResult([geo.boothId]);
      }
      win.mapGlobal.setView([geo.lat, geo.lng], Math.max(win.mapGlobal.getZoom(), 2));
      if (geo.poly && geo.poly.openPopup) geo.poly.openPopup();
    } catch (_) {}
  }

  function routeBetween(fromId, toId) {
    const fromGeo = getBoothGeometry(fromId);
    const toGeo = getBoothGeometry(toId);
    if (!fromGeo) throw new Error('找不到起点展台几何: ' + fromId);
    if (!toGeo) throw new Error('找不到终点展台几何: ' + toId);
    ensureGrid();
    const start = nearestWalkable(fromGeo.lat, fromGeo.lng);
    const goal = nearestWalkable(toGeo.lat, toGeo.lng);
    const path = astar(start, goal);
    if (!path || path.length < 2) throw new Error('未找到可走路径（通道可能被堵）');
    const stats = drawRoute(fromGeo, toGeo, path);
    return { fromGeo, toGeo, path, stats };
  }

  function describeBooth(b) {
    if (!b) return '未选择';
    const geo = typeof b === 'object' && b.lat != null ? b : getBoothGeometry(b.boothId || b);
    const meta = catalog.find((x) => x.boothId === Number(b.boothId || b)) || {};
    const name = (geo && geo.name) || meta.name || '';
    const label = (geo && geo.label) || meta.label || '';
    return `${name || '展台'}${label ? ' · #' + label : ''}`.trim();
  }

  function updatePanelStatus(extra) {
    const el = document.getElementById('sz2026-route-status');
    if (!el) return;
    const fromText = fromBooth ? describeBooth(fromBooth) : '（先搜索并选择起点）';
    const toText = toBooth ? describeBooth(toBooth) : '（再搜索并选择终点）';
    el.innerHTML = `
      <div><b>起点</b>：${escapeHtml(fromText)}</div>
      <div><b>终点</b>：${escapeHtml(toText)}</div>
      ${extra ? `<div style="margin-top:6px;color:#9f1239">${escapeHtml(extra)}</div>` : ''}
    `;
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function selectBooth(item, mode) {
    // mode: 'auto' | 'from' | 'to'
    const geo = getBoothGeometry(item.boothId);
    if (!geo) {
      toast('地图上找不到该展台（可能不在当前图）');
      return;
    }
    const picked = { ...item, ...geo };

    if (mode === 'from' || (mode === 'auto' && !fromBooth)) {
      fromBooth = picked;
      toBooth = null;
      clearRoute();
      focusBooth(geo);
      updatePanelStatus('已设起点。请再搜索下一个展台作为终点。');
      toast(`起点：${describeBooth(picked)}`);
      return;
    }

    if (mode === 'to' || mode === 'auto') {
      // 连续导航：若已有终点，把旧终点变成新起点
      if (mode === 'auto' && toBooth) {
        fromBooth = toBooth;
      }
      toBooth = picked;
      focusBooth(geo);
      try {
        const { stats } = routeBetween(fromBooth.boothId, toBooth.boothId);
        const msg = `路径约 ${stats.dist.toFixed(0)} 图单位 · ${stats.hint}`;
        updatePanelStatus(msg);
        toast(`路线：${describeBooth(fromBooth)} → ${describeBooth(toBooth)}`);
      } catch (e) {
        updatePanelStatus(e.message || String(e));
        toast('规划失败：' + (e.message || e));
      }
    }
  }

  // ========== UI ==========
  function injectStyles() {
    if (document.getElementById('sz2026-route-style')) return;
    const style = document.createElement('style');
    style.id = 'sz2026-route-style';
    style.textContent = `
      #sz2026-route-panel {
        position: fixed;
        top: 72px;
        left: 12px;
        z-index: 2147483645;
        width: min(340px, calc(100vw - 24px));
        background: rgba(255,255,255,.97);
        border: 1px solid rgba(15,23,42,.12);
        border-radius: 12px;
        box-shadow: 0 12px 32px rgba(15,23,42,.18);
        font: 13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
        color: #0f172a;
        overflow: hidden;
      }
      #sz2026-route-panel .hd {
        display:flex; align-items:center; justify-content:space-between;
        padding:10px 12px; background:#0f172a; color:#fff; font-weight:700;
      }
      #sz2026-route-panel .hd button {
        border:0; background:transparent; color:#fff; cursor:pointer; font-size:16px; line-height:1;
      }
      #sz2026-route-panel .bd { padding:10px 12px 12px; }
      #sz2026-route-panel input[type="search"] {
        width:100%; box-sizing:border-box; padding:9px 10px; border:1px solid #cbd5e1;
        border-radius:8px; outline:none; font:inherit;
      }
      #sz2026-route-panel input[type="search"]:focus { border-color:#2563eb; box-shadow:0 0 0 3px rgba(37,99,235,.15); }
      #sz2026-route-results {
        margin-top:8px; max-height:220px; overflow:auto; border:1px solid #e2e8f0; border-radius:8px;
        display:none;
      }
      #sz2026-route-results button {
        display:block; width:100%; text-align:left; border:0; border-bottom:1px solid #f1f5f9;
        background:#fff; padding:8px 10px; cursor:pointer; font:inherit; color:inherit;
      }
      #sz2026-route-results button:hover { background:#eff6ff; }
      #sz2026-route-results .meta { color:#64748b; font-size:12px; }
      #sz2026-route-status {
        margin-top:10px; padding:8px 10px; background:#f8fafc; border-radius:8px; font-size:12px; color:#334155;
      }
      #sz2026-route-actions { display:flex; gap:6px; margin-top:8px; flex-wrap:wrap; }
      #sz2026-route-actions button {
        flex:1; min-width:90px; border:1px solid #cbd5e1; background:#fff; border-radius:8px;
        padding:7px 8px; cursor:pointer; font:inherit;
      }
      #sz2026-route-actions button.primary { background:#2563eb; border-color:#2563eb; color:#fff; }
      #sz2026-route-actions button.danger { background:#fff1f2; border-color:#fecdd3; color:#9f1239; }
      #sz2026-route-fab {
        position:fixed; top:72px; left:12px; z-index:2147483644; display:none;
        border:0; border-radius:999px; padding:10px 14px; background:#0f172a; color:#fff;
        box-shadow:0 8px 20px rgba(0,0,0,.25); cursor:pointer; font:600 13px/1 sans-serif;
      }
      .sz2026-route-marker { background:transparent !important; border:0 !important; }
    `;
    document.documentElement.appendChild(style);
  }

  function createPanel() {
    if (document.getElementById('sz2026-route-panel')) return;
    injectStyles();

    const fab = document.createElement('button');
    fab.id = 'sz2026-route-fab';
    fab.type = 'button';
    fab.textContent = '路径规划';
    fab.addEventListener('click', () => {
      document.getElementById('sz2026-route-panel').style.display = 'block';
      fab.style.display = 'none';
    });
    document.documentElement.appendChild(fab);

    const panel = document.createElement('div');
    panel.id = 'sz2026-route-panel';
    panel.innerHTML = `
      <div class="hd">
        <span>展台搜索 / 路径规划</span>
        <button type="button" id="sz2026-route-minimize" title="最小化">–</button>
      </div>
      <div class="bd">
        <input id="sz2026-route-q" type="search" placeholder="搜展位号或公司名，例如 5265 / Churu" autocomplete="off" />
        <div id="sz2026-route-results"></div>
        <div id="sz2026-route-status"></div>
        <div id="sz2026-route-actions">
          <button type="button" id="sz2026-route-set-from">设为起点</button>
          <button type="button" id="sz2026-route-set-to" class="primary">设为终点并规划</button>
          <button type="button" id="sz2026-route-clear" class="danger">清除路径</button>
          <button type="button" id="sz2026-route-annotate">同步标注</button>
        </div>
        <div style="margin-top:8px;color:#64748b;font-size:11px;line-height:1.45">
          用法：搜索并点选第一个展台作为<strong>起点</strong>，再搜索点选第二个展台，地图会画出红色步行路径。再搜第三个时，会从上一终点继续规划。
        </div>
      </div>
    `;
    document.documentElement.appendChild(panel);

    const q = panel.querySelector('#sz2026-route-q');
    const results = panel.querySelector('#sz2026-route-results');
    let pending = null;
    let debounceT = null;

    const renderResults = (items) => {
      if (!items.length) {
        results.style.display = 'none';
        results.innerHTML = '';
        return;
      }
      results.style.display = 'block';
      results.innerHTML = items.map((it) => `
        <button type="button" data-id="${it.boothId}">
          <div>${escapeHtml(it.name || '(未命名)')}</div>
          <div class="meta">展位 ${escapeHtml(it.label || '-')} · ID ${it.boothId}</div>
        </button>
      `).join('');
      results.querySelectorAll('button').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = Number(btn.getAttribute('data-id'));
          const item = catalog.find((x) => x.boothId === id);
          if (!item) return;
          pending = item;
          results.style.display = 'none';
          q.value = `${item.name} (${item.label})`;
          selectBooth(item, 'auto');
        });
      });
    };

    q.addEventListener('input', () => {
      clearTimeout(debounceT);
      debounceT = setTimeout(() => {
        if (!catalog.length) buildCatalog();
        renderResults(searchCatalog(q.value, 12));
      }, 120);
    });

    q.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (!catalog.length) buildCatalog();
        const items = searchCatalog(q.value, 1);
        if (items[0]) {
          pending = items[0];
          results.style.display = 'none';
          selectBooth(items[0], 'auto');
        }
      }
    });

    panel.querySelector('#sz2026-route-set-from').addEventListener('click', () => {
      if (!pending && q.value) {
        const items = searchCatalog(q.value, 1);
        pending = items[0] || null;
      }
      if (!pending) return toast('请先搜索并选择一个展台');
      selectBooth(pending, 'from');
    });

    panel.querySelector('#sz2026-route-set-to').addEventListener('click', () => {
      if (!pending && q.value) {
        const items = searchCatalog(q.value, 1);
        pending = items[0] || null;
      }
      if (!fromBooth) return toast('请先设置起点');
      if (!pending) return toast('请先搜索并选择终点展台');
      selectBooth(pending, 'to');
    });

    panel.querySelector('#sz2026-route-clear').addEventListener('click', () => {
      clearRoute();
      fromBooth = null;
      toBooth = null;
      pending = null;
      updatePanelStatus();
      toast('已清除路径与起终点');
    });

    panel.querySelector('#sz2026-route-annotate').addEventListener('click', () => {
      runAnnotate().catch((e) => toast('标注失败: ' + (e.message || e)));
    });

    panel.querySelector('#sz2026-route-minimize').addEventListener('click', () => {
      panel.style.display = 'none';
      fab.style.display = 'block';
    });

    updatePanelStatus();
  }

  // ========== 启动 ==========
  async function boot() {
    createPanel();
    await waitFor(() => win.mapGlobal && win.eventMap && win.L, READY_TIMEOUT_MS);
    // 等展商列表渲染
    await waitFor(() => document.querySelectorAll('.listTableBody tr[data-boothid]').length > 50, READY_TIMEOUT_MS);
    buildCatalog();
    try { ensureGrid(); } catch (e) { console.warn('grid later', e); }
    updatePanelStatus();
    toast('路径规划面板已就绪：左上角搜索展台', 3500);

    if (AUTO_ANNOTATE) {
      runAnnotate().catch((e) => console.warn('[SZ2026] annotate', e));
    }
  }

  win.SZ2026Annotate = {
    run: runAnnotate,
    ids: IDS,
    version: '2.0.0'
  };

  win.SZ2026Route = {
    search: (q) => searchCatalog(q, 20),
    select: (boothId, mode) => {
      const item = catalog.find((x) => x.boothId === Number(boothId));
      if (!item) throw new Error('not in catalog');
      selectBooth(item, mode || 'auto');
    },
    route: routeBetween,
    clear: () => {
      clearRoute();
      fromBooth = null;
      toBooth = null;
      updatePanelStatus();
    },
    rebuildGrid: () => { gridCache = null; return buildGrid(); },
    version: '2.0.0'
  };

  boot().catch((e) => {
    console.error('[SZ2026] boot failed', e);
    toast('初始化失败: ' + (e.message || e), 8000);
  });
})();
