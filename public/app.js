(() => {
  "use strict";

  const INVESTOR_NAMES = {
    a: "三大法人合計",
    f: "外資",
    t: "投信",
    d: "自營商",
  };

  const QUADRANTS = {
    rising: { key: "rising", name: "漲潮", desc: "買超＋加速", cssVar: "--q-rising" },
    stabilizing: { key: "stabilizing", name: "止跌", desc: "賣超＋收斂", cssVar: "--q-stabilizing" },
    cooling: { key: "cooling", name: "降溫", desc: "買超＋趨緩", cssVar: "--q-cooling" },
    ebbing: { key: "ebbing", name: "退潮", desc: "賣超＋惡化", cssVar: "--q-ebbing" },
  };

  const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

  const state = {
    raw: null,
    series: {}, // series[inv][sectorId] = { daily, x5d, avg5, avg20, yAccel, quad, breadthBuy }
    sectorRet5: {}, // sectorRet5[sectorId] = Float64Array(nDays) equal-weight 5-day price return (%)
    catMap: new Map(),
    sectorMap: new Map(),
    selectedSectors: new Set(),
    investor: "a",
    scaleMode: "sqrt", // 'sqrt' | 'linear'
    trailMode: "all", // 'all' | 'focus' | 'none'
    showLabels: true,
    sliderStartIdx: 24,
    currentDateIdx: 24,
    animPos: 24,
    isPlaying: false,
    playTimerReq: null,
    lastFrameTs: 0,
    msPerDay: 520,
    hoveredSectorId: null,
    activeDetailSectorId: null,
    rankOnlySelected: true,
    rankSearch: "",
    rankSort: { key: "x5d", dir: "desc" },
    constSort: { key: "day5", dir: "desc" },
    renderedBubbles: [],
    axisDomain: { maxX: 100, maxY: 20 },
    view: { zoom: 1.0, panX: 0, panY: 0 }, // Zoom & Pan in normalized plot space
    isDraggingCanvas: false,
    dragMoved: false,
    dragStart: { x: 0, y: 0, panX: 0, panY: 0 },
    theme: localStorage.getItem("tw_flow_theme") || "dark",
  };

  // DOM Elements
  const el = {
    latestDateBadge: document.getElementById("latestDateBadge"),
    updatedAtBadge: document.getElementById("updatedAtBadge"),
    btnExportPng: document.getElementById("btnExportPng"),
    btnRefreshNow: document.getElementById("btnRefreshNow"),
    btnThemeToggle: document.getElementById("btnThemeToggle"),
    investorTabs: document.getElementById("investorTabs"),
    btnScaleSqrt: document.getElementById("btnScaleSqrt"),
    btnScaleLinear: document.getElementById("btnScaleLinear"),
    btnTrailAll: document.getElementById("btnTrailAll"),
    btnTrailFocus: document.getElementById("btnTrailFocus"),
    btnTrailNone: document.getElementById("btnTrailNone"),
    btnLabelsToggle: document.getElementById("btnLabelsToggle"),
    btnPlay: document.getElementById("btnPlay"),
    playIcon: document.getElementById("playIcon"),
    playText: document.getElementById("playText"),
    btnPrevDay: document.getElementById("btnPrevDay"),
    btnNextDay: document.getElementById("btnNextDay"),
    playSpeed: document.getElementById("playSpeed"),
    dateSlider: document.getElementById("dateSlider"),
    sliderMinDate: document.getElementById("sliderMinDate"),
    sliderMaxDate: document.getElementById("sliderMaxDate"),
    currentDateLabel: document.getElementById("currentDateLabel"),
    radarPrevDate: document.getElementById("radarPrevDate"),
    radarCurrDate: document.getElementById("radarCurrDate"),
    rotationRadarList: document.getElementById("rotationRadarList"),
    quickFilterBar: document.getElementById("quickFilterBar"),
    twoTierMenu: document.getElementById("twoTierMenu"),
    selectedCount: document.getElementById("selectedCount"),
    totalSectorCount: document.getElementById("totalSectorCount"),
    btnSelectAll: document.getElementById("btnSelectAll"),
    btnClearAll: document.getElementById("btnClearAll"),
    categoryLegend: document.getElementById("categoryLegend"),
    quadrantCounts: document.getElementById("quadrantCounts"),
    canvasContainer: document.getElementById("canvasContainer"),
    canvas: document.getElementById("bubbleCanvas"),
    btnZoomIn: document.getElementById("btnZoomIn"),
    btnZoomOut: document.getElementById("btnZoomOut"),
    btnZoomReset: document.getElementById("btnZoomReset"),
    chartEmptyOverlay: document.getElementById("chartEmptyOverlay"),
    chartTooltip: document.getElementById("chartTooltip"),
    detailPlaceholder: document.getElementById("detailPlaceholder"),
    detailContent: document.getElementById("detailContent"),
    detailCatPill: document.getElementById("detailCatPill"),
    detailSectorName: document.getElementById("detailSectorName"),
    detailQuadPill: document.getElementById("detailQuadPill"),
    detailConsensusPill: document.getElementById("detailConsensusPill"),
    detailDateTag: document.getElementById("detailDateTag"),
    btnCloseDetail: document.getElementById("btnCloseDetail"),
    detailMetricsGrid: document.getElementById("detailMetricsGrid"),
    detailInstiBars: document.getElementById("detailInstiBars"),
    detailMiniBars: document.getElementById("detailMiniBars"),
    detailStockCount: document.getElementById("detailStockCount"),
    constituentTable: document.getElementById("constituentTable"),
    constituentTbody: document.getElementById("constituentTbody"),
    rankingDateLabel: document.getElementById("rankingDateLabel"),
    chkRankOnlySelected: document.getElementById("chkRankOnlySelected"),
    rankSearchInput: document.getElementById("rankSearchInput"),
    btnExportCsv: document.getElementById("btnExportCsv"),
    rankingTable: document.getElementById("rankingTable"),
    rankingTbody: document.getElementById("rankingTbody"),
    sectorDetailCard: document.getElementById("sectorDetailCard"),
  };

  function applyTheme(theme) {
    state.theme = theme;
    if (theme === "light") {
      document.documentElement.setAttribute("data-theme", "light");
      el.btnThemeToggle.textContent = "🌙 深色";
    } else {
      document.documentElement.removeAttribute("data-theme");
      el.btnThemeToggle.textContent = "☀ 淺色";
    }
    localStorage.setItem("tw_flow_theme", theme);
    if (state.raw) requestDraw();
  }

  function getCssColor(varName) {
    return getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
  }

  function hexToRgba(hex, alpha) {
    const clean = hex.replace("#", "").trim();
    if (clean.length === 3) {
      const r = parseInt(clean[0] + clean[0], 16);
      const g = parseInt(clean[1] + clean[1], 16);
      const b = parseInt(clean[2] + clean[2], 16);
      return `rgba(${r},${g},${b},${alpha})`;
    }
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }

  function formatDateWithWeekday(isoDate) {
    if (!isoDate) return "--";
    const [y, m, d] = isoDate.split("-").map(Number);
    const dtObj = new Date(y, m - 1, d);
    const wd = WEEKDAYS[dtObj.getDay()];
    return `${isoDate}（週${wd}）`;
  }

  function fmtYi(val, decimals = 2, withSign = true) {
    if (val === null || val === undefined || Number.isNaN(val)) return "--";
    const absV = Math.abs(val);
    const sign = val > 0.00005 ? (withSign ? "+" : "") : val < -0.00005 ? "-" : "";
    if (absV >= 100) return `${sign}${absV.toFixed(1)} 億`;
    return `${sign}${absV.toFixed(decimals)} 億`;
  }

  function fmtPct(val) {
    if (val === null || val === undefined || Number.isNaN(val)) return "--";
    const sign = val > 0.005 ? "+" : val < -0.005 ? "" : "";
    return `${sign}${val.toFixed(2)}%`;
  }

  function valClass(v) {
    if (v > 0.0005) return "val-pos";
    if (v < -0.0005) return "val-neg";
    return "val-zero";
  }

  function classifyQuadrant(x, y) {
    if (x >= 0 && y >= 0) return "rising";
    if (x < 0 && y >= 0) return "stabilizing";
    if (x >= 0 && y < 0) return "cooling";
    return "ebbing";
  }

  // Foreign vs Investment Trust 5D Consensus Classification
  function getConsensusInfo(sectorId, idx) {
    const f5 = state.series.f[sectorId].x5d[idx];
    const t5 = state.series.t[sectorId].x5d[idx];
    if (f5 > 0.01 && t5 > 0.01) {
      return { key: "both_buy", label: "🔥 土洋同買", cls: "cons-buy", order: 1 };
    }
    if (f5 <= 0.01 && t5 > 0.01) {
      return { key: "trust_buy", label: "⚡ 投信認養", cls: "cons-div", order: 2 };
    }
    if (f5 > 0.01 && t5 <= 0.01) {
      return { key: "foreign_buy", label: "⚡ 外資獨買", cls: "cons-div", order: 3 };
    }
    return { key: "both_sell", label: "❄️ 土洋同賣", cls: "cons-sell", order: 4 };
  }

  function getStockRet5Pct(sd, idx) {
    if (!sd || idx < 1) return 0;
    const baseIdx = Math.max(0, idx - 5);
    const cNow = sd.c[idx];
    const cBase = sd.c[baseIdx];
    if (cNow && cBase && cBase > 0) {
      return ((cNow - cBase) / cBase) * 100;
    }
    return 0;
  }

  function buildSeriesCache(data) {
    state.catMap.clear();
    state.sectorMap.clear();
    data.categories.forEach((c) => state.catMap.set(c.name, c));
    data.sectors.forEach((s) => state.sectorMap.set(s.id, s));

    const nDays = data.dates.length;
    const invKeys = ["a", "f", "t", "d"];
    state.series = {};
    state.sectorRet5 = {};

    // Precompute equal-weight 5-day price return per sector
    for (const sec of data.sectors) {
      const ret5Arr = new Float64Array(nDays);
      for (let i = 0; i < nDays; i++) {
        let sumR = 0;
        let cntR = 0;
        for (const st of sec.stocks) {
          const sd = data.stock_daily[st.code];
          if (!sd || !sd.c[i]) continue;
          sumR += getStockRet5Pct(sd, i);
          cntR++;
        }
        ret5Arr[i] = cntR > 0 ? sumR / cntR : 0;
      }
      state.sectorRet5[sec.id] = ret5Arr;
    }

    for (const inv of invKeys) {
      state.series[inv] = {};
      for (const sec of data.sectors) {
        const daily = new Float64Array(nDays);
        for (const st of sec.stocks) {
          const sd = data.stock_daily[st.code];
          if (!sd) continue;
          const arr = sd[inv];
          for (let i = 0; i < nDays; i++) {
            daily[i] += arr[i] / 10000.0;
          }
        }

        const x5d = new Float64Array(nDays);
        const avg5 = new Float64Array(nDays);
        const avg20 = new Float64Array(nDays);
        const yAccel = new Float64Array(nDays);
        const breadthBuy = new Uint8Array(nDays);
        const quad = new Array(nDays).fill("rising");

        for (let i = 0; i < nDays; i++) {
          const s5Start = Math.max(0, i - 4);
          let sum5 = 0;
          const cnt5 = i - s5Start + 1;
          for (let k = s5Start; k <= i; k++) sum5 += daily[k];

          // Count how many constituent stocks have net positive 5-day flow
          let posStocks = 0;
          for (const st of sec.stocks) {
            const sd = data.stock_daily[st.code];
            if (!sd) continue;
            let stSum = 0;
            for (let k = s5Start; k <= i; k++) stSum += sd[inv][k];
            if (stSum > 0) posStocks++;
          }
          breadthBuy[i] = posStocks;

          const p20End = i - 5;
          const p20Start = Math.max(0, i - 24);
          let sum20 = 0;
          let cnt20 = 0;
          if (p20End >= 0) {
            for (let k = p20Start; k <= p20End; k++) {
              sum20 += daily[k];
              cnt20++;
            }
          }

          const a5 = sum5 / cnt5;
          const a20 = cnt20 > 0 ? sum20 / cnt20 : 0;
          const ya = a5 - a20;

          x5d[i] = sum5;
          avg5[i] = a5;
          avg20[i] = a20;
          yAccel[i] = ya;
          quad[i] = classifyQuadrant(sum5, ya);
        }

        state.series[inv][sec.id] = { daily, x5d, avg5, avg20, yAccel, quad, breadthBuy };
      }
    }
  }

  function recomputeAxisDomain() {
    if (!state.raw) return;
    const invSeries = state.series[state.investor];
    const startIdx = Math.max(24, state.sliderStartIdx - 14);
    const endIdx = state.raw.dates.length - 1;
    let maxAbsX = 10;
    let maxAbsY = 2;

    const activeIds =
      state.selectedSectors.size > 0
        ? Array.from(state.selectedSectors)
        : state.raw.sectors.map((s) => s.id);

    for (const sid of activeIds) {
      const s = invSeries[sid];
      if (!s) continue;
      for (let i = startIdx; i <= endIdx; i++) {
        const ax = Math.abs(s.x5d[i]);
        const ay = Math.abs(s.yAccel[i]);
        if (ax > maxAbsX) maxAbsX = ax;
        if (ay > maxAbsY) maxAbsY = ay;
      }
    }

    state.axisDomain = {
      maxX: maxAbsX * 1.12,
      maxY: maxAbsY * 1.15,
    };
  }

  function transformCoord(val, maxVal) {
    if (maxVal <= 0) return 0;
    const clamped = Math.max(-maxVal * 4, Math.min(maxVal * 4, val));
    if (state.scaleMode === "sqrt") {
      return Math.sign(clamped) * Math.sqrt(Math.abs(clamped) / maxVal);
    }
    return clamped / maxVal;
  }

  function pickAxisTicks(maxVal, zoom) {
    const effMax = maxVal / Math.max(1, zoom * 0.85);
    const candidates = [
      0.2, 0.5, 1, 2, 3, 5, 10, 15, 20, 30, 50, 75, 100, 150, 200, 300, 500, 800, 1000, 1500, 2000,
    ];
    if (state.scaleMode === "sqrt") {
      const chosen = [];
      let lastNorm = 0;
      for (const c of candidates) {
        if (c >= maxVal * 1.5) break;
        const norm = Math.sqrt(c / maxVal) * zoom;
        if (norm > 1.35) break;
        if (norm - lastNorm >= 0.22) {
          chosen.push(c);
          lastNorm = norm;
        }
      }
      return chosen;
    } else {
      const step = candidates.find((c) => effMax / c <= 4.2) || effMax / 3;
      const chosen = [];
      for (let v = step; v < maxVal * 1.5; v += step) {
        if ((v / maxVal) * zoom > 1.35) break;
        chosen.push(Number(v.toFixed(1)));
      }
      return chosen;
    }
  }

  // Render Daily Quadrant Rotation Radar
  function renderRotationRadar() {
    if (!state.raw) return;
    const idx = state.currentDateIdx;
    const prevIdx = Math.max(24, idx - 1);
    el.radarPrevDate.textContent = state.raw.dates[prevIdx].slice(5);
    el.radarCurrDate.textContent = state.raw.dates[idx].slice(5);

    const invSeries = state.series[state.investor];
    const transitions = [];

    // Priority order: entering Rising first, then Stabilizing, Cooling, Ebbing
    const priority = { rising: 1, stabilizing: 2, cooling: 3, ebbing: 4 };

    for (const sec of state.raw.sectors) {
      const s = invSeries[sec.id];
      const qPrev = s.quad[prevIdx];
      const qCurr = s.quad[idx];
      if (qPrev !== qCurr) {
        transitions.push({
          sec,
          qPrev,
          qCurr,
          x5d: s.x5d[idx],
          order: priority[qCurr],
        });
      }
    }

    transitions.sort((a, b) => a.order - b.order || Math.abs(b.x5d) - Math.abs(a.x5d));

    if (transitions.length === 0) {
      el.rotationRadarList.innerHTML = `<span class="radar-empty">當日 30 個板塊均維持於原象限，無跨象限轉折</span>`;
      return;
    }

    el.rotationRadarList.innerHTML = transitions
      .map((tr) => {
        const cat = state.catMap.get(tr.sec.category);
        const catCol = cat ? cat.color : "#94A3B8";
        const prevQ = QUADRANTS[tr.qPrev];
        const currQ = QUADRANTS[tr.qCurr];
        const currCol = getCssColor(currQ.cssVar);
        return `
          <button type="button" class="radar-chip" data-radar-sec="${tr.sec.id}" title="點擊定位「${tr.sec.name}」並展開成分股明細">
            <i class="cat-dot" style="background:${catCol}"></i>
            <span>${tr.sec.name}</span>
            <span class="radar-arrow">${prevQ.name} →</span>
            <span style="color:${currCol}">${currQ.name}</span>
          </button>
        `;
      })
      .join("");
  }

  function renderCategoryLegend() {
    el.categoryLegend.innerHTML = "";
    for (const cat of state.raw.categories) {
      const span = document.createElement("span");
      span.className = "cat-legend-item";
      span.innerHTML = `<i class="cat-dot" style="background:${cat.color}"></i>${cat.name}`;
      el.categoryLegend.appendChild(span);
    }
  }

  function renderTwoTierMenu() {
    el.twoTierMenu.innerHTML = "";
    const totalSectors = state.raw.sectors.length;
    el.totalSectorCount.textContent = String(totalSectors);
    el.selectedCount.textContent = String(state.selectedSectors.size);

    for (const cat of state.raw.categories) {
      const catSectors = state.raw.sectors.filter((s) => s.category === cat.name);
      if (catSectors.length === 0) continue;

      const selectedInCat = catSectors.filter((s) => state.selectedSectors.has(s.id)).length;
      const allOn = selectedInCat === catSectors.length;
      const noneOn = selectedInCat === 0;

      const row = document.createElement("div");
      row.className = "tier-row";

      const catBtn = document.createElement("button");
      catBtn.type = "button";
      catBtn.className = `cat-cell-btn ${allOn ? "all-on" : noneOn ? "none-on" : "partial-on"}`;
      catBtn.style.setProperty("--cat-color", cat.color);
      catBtn.title = allOn ? `點擊取消全部「${cat.name}」細項` : `點擊全選「${cat.name}」所有細項`;
      catBtn.innerHTML = `
        <span class="cat-cell-left">
          <i class="cat-dot" style="background:${cat.color}"></i>
          <span>${cat.name}</span>
        </span>
        <span class="cat-count">${selectedInCat}/${catSectors.length}</span>
      `;
      catBtn.addEventListener("click", () => {
        if (allOn) {
          catSectors.forEach((s) => state.selectedSectors.delete(s.id));
        } else {
          catSectors.forEach((s) => state.selectedSectors.add(s.id));
        }
        onSelectionChanged();
      });

      const subGrid = document.createElement("div");
      subGrid.className = "subsector-grid";

      for (const sec of catSectors) {
        const isSel = state.selectedSectors.has(sec.id);
        const isDetail = state.activeDetailSectorId === sec.id;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `sector-cell-btn ${isSel ? "selected" : ""} ${isDetail ? "active-detail" : ""}`;
        btn.style.setProperty("--cat-color", cat.color);
        btn.title = `${sec.name}（${sec.stocks.length} 檔代表股）`;
        btn.innerHTML = `<i class="sec-check"></i><span class="sec-label">${sec.name}</span>`;
        btn.addEventListener("click", () => {
          if (state.selectedSectors.has(sec.id)) {
            state.selectedSectors.delete(sec.id);
          } else {
            state.selectedSectors.add(sec.id);
          }
          onSelectionChanged();
        });
        subGrid.appendChild(btn);
      }

      row.appendChild(catBtn);
      row.appendChild(subGrid);
      el.twoTierMenu.appendChild(row);
    }
  }

  function onSelectionChanged() {
    renderTwoTierMenu();
    recomputeAxisDomain();
    el.chartEmptyOverlay.hidden = state.selectedSectors.size > 0;
    updateQuadrantSummary();
    requestDraw();
    renderRankingTable();
  }

  function applyQuickFilter(mode) {
    if (!state.raw) return;
    const idx = state.currentDateIdx;
    const prevIdx = Math.max(24, idx - 1);
    const invSeries = state.series[state.investor];
    state.selectedSectors.clear();

    for (const sec of state.raw.sectors) {
      const s = invSeries[sec.id];
      if (mode in QUADRANTS) {
        if (s.quad[idx] === mode) state.selectedSectors.add(sec.id);
      } else if (mode === "consensus_buy") {
        if (getConsensusInfo(sec.id, idx).key === "both_buy") {
          state.selectedSectors.add(sec.id);
        }
      } else if (mode === "rotated") {
        if (s.quad[idx] !== s.quad[prevIdx]) {
          state.selectedSectors.add(sec.id);
        }
      }
    }
    onSelectionChanged();
  }

  function splitSegmentByQuadrants(x1, y1, x2, y2) {
    const cuts = [0, 1];
    const dx = x2 - x1;
    const dy = y2 - y1;
    if (Math.abs(dx) > 1e-9) {
      const ux = -x1 / dx;
      if (ux > 1e-6 && ux < 1 - 1e-6) cuts.push(ux);
    }
    if (Math.abs(dy) > 1e-9) {
      const uy = -y1 / dy;
      if (uy > 1e-6 && uy < 1 - 1e-6) cuts.push(uy);
    }
    cuts.sort((a, b) => a - b);

    const pieces = [];
    for (let i = 0; i < cuts.length - 1; i++) {
      const ua = cuts[i];
      const ub = cuts[i + 1];
      if (ub - ua < 1e-6) continue;
      const xa = x1 + dx * ua;
      const ya = y1 + dy * ua;
      const xb = x1 + dx * ub;
      const yb = y1 + dy * ub;
      const xm = 0.5 * (xa + xb);
      const ym = 0.5 * (ya + yb);
      pieces.push({
        xa,
        ya,
        xb,
        yb,
        quad: classifyQuadrant(xm, ym),
      });
    }
    return pieces;
  }

  function getInterpolatedPoint(secSeries, pos) {
    const n = state.raw.dates.length;
    const clamped = Math.max(0, Math.min(n - 1, pos));
    const i0 = Math.floor(clamped);
    const i1 = Math.min(n - 1, i0 + 1);
    const f = clamped - i0;
    const x = secSeries.x5d[i0] * (1 - f) + secSeries.x5d[i1] * f;
    const y = secSeries.yAccel[i0] * (1 - f) + secSeries.yAccel[i1] * f;
    return { x, y, quad: classifyQuadrant(x, y) };
  }

  let drawPending = false;
  function requestDraw() {
    if (drawPending) return;
    drawPending = true;
    requestAnimationFrame(() => {
      drawPending = false;
      drawBubbleChart();
    });
  }

  function drawBubbleChart(exportBanner = false) {
    if (!state.raw) return;
    const canvas = el.canvas;
    const rect = el.canvasContainer.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(300, Math.floor(rect.width));
    const height = Math.max(320, Math.floor(rect.height));

    if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
    }

    const ctx = canvas.getContext("2d");
    ctx.save();
    ctx.scale(dpr, dpr);

    const isMobile = width < 600;
    const topExtra = exportBanner ? 32 : 0;
    const pad = {
      left: isMobile ? 48 : 66,
      right: isMobile ? 16 : 28,
      top: (isMobile ? 22 : 28) + topExtra,
      bottom: isMobile ? 40 : 46,
    };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    // Origin pixel coordinates shifted by user pan/zoom
    const { zoom, panX, panY } = state.view;
    const cx = pad.left + plotW / 2 + panX;
    const cy = pad.top + plotH / 2 + panY;

    const bgCol = getCssColor("--canvas-bg");
    const gridCol = getCssColor("--canvas-grid");
    const axisCol = getCssColor("--canvas-axis");
    const textCol = getCssColor("--canvas-text");
    const qColors = {
      rising: getCssColor("--q-rising"),
      stabilizing: getCssColor("--q-stabilizing"),
      cooling: getCssColor("--q-cooling"),
      ebbing: getCssColor("--q-ebbing"),
    };

    ctx.fillStyle = bgCol;
    ctx.fillRect(0, 0, width, height);

    if (exportBanner) {
      ctx.fillStyle = textCol;
      ctx.font = `700 ${isMobile ? 12 : 14}px -apple-system, BlinkMacSystemFont, sans-serif`;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      const iso = state.raw.dates[state.currentDateIdx];
      ctx.fillText(
        `台股${INVESTOR_NAMES[state.investor]}四象限泡泡圖｜${iso}｜${state.raw.meta.disclaimer}`,
        pad.left,
        20
      );
    }

    const { maxX, maxY } = state.axisDomain;
    const toPxX = (xVal) => cx + transformCoord(xVal, maxX) * (plotW / 2) * zoom;
    const toPxY = (yVal) => cy - transformCoord(yVal, maxY) * (plotH / 2) * zoom;

    // Clipped quadrant ambient tint inside plot area
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.left, pad.top, plotW, plotH);
    ctx.clip();

    const plotRight = pad.left + plotW;
    const plotBottom = pad.top + plotH;
    const clampX = Math.max(pad.left, Math.min(plotRight, cx));
    const clampY = Math.max(pad.top, Math.min(plotBottom, cy));

    const tints = [
      { x: clampX, y: pad.top, w: plotRight - clampX, h: clampY - pad.top, col: qColors.rising },
      { x: pad.left, y: pad.top, w: clampX - pad.left, h: clampY - pad.top, col: qColors.stabilizing },
      { x: clampX, y: clampY, w: plotRight - clampX, h: plotBottom - clampY, col: qColors.cooling },
      { x: pad.left, y: clampY, w: clampX - pad.left, h: plotBottom - clampY, col: qColors.ebbing },
    ];
    for (const t of tints) {
      if (t.w > 0 && t.h > 0) {
        ctx.fillStyle = hexToRgba(t.col, state.theme === "light" ? 0.035 : 0.045);
        ctx.fillRect(t.x, t.y, t.w, t.h);
      }
    }
    ctx.restore();

    // Grid lines & Ticks
    const xTicks = pickAxisTicks(maxX, zoom);
    const yTicks = pickAxisTicks(maxY, zoom);

    ctx.lineWidth = 1;
    ctx.strokeStyle = gridCol;
    ctx.fillStyle = textCol;
    ctx.font = `${isMobile ? 10 : 11}px -apple-system, BlinkMacSystemFont, sans-serif`;

    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (const tk of xTicks) {
      for (const sgn of [-1, 1]) {
        const val = tk * sgn;
        const px = toPxX(val);
        if (px < pad.left + 4 || px > plotRight - 4) continue;
        ctx.beginPath();
        ctx.moveTo(px, pad.top);
        ctx.lineTo(px, plotBottom);
        ctx.stroke();

        const lbl = `${sgn > 0 ? "+" : "-"}${tk}`;
        ctx.globalAlpha = 0.72;
        ctx.fillText(lbl, px, plotBottom + 6);
        ctx.globalAlpha = 1;
      }
    }
    if (cx >= pad.left && cx <= plotRight) {
      ctx.globalAlpha = 0.72;
      ctx.fillText("0", cx, plotBottom + 6);
      ctx.globalAlpha = 1;
    }

    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const tk of yTicks) {
      for (const sgn of [-1, 1]) {
        const val = tk * sgn;
        const py = toPxY(val);
        if (py < pad.top + 4 || py > plotBottom - 4) continue;
        ctx.beginPath();
        ctx.moveTo(pad.left, py);
        ctx.lineTo(plotRight, py);
        ctx.stroke();

        const lbl = `${sgn > 0 ? "+" : "-"}${tk}`;
        ctx.globalAlpha = 0.72;
        ctx.fillText(lbl, pad.left - 7, py);
        ctx.globalAlpha = 1;
      }
    }
    if (cy >= pad.top && cy <= plotBottom) {
      ctx.globalAlpha = 0.72;
      ctx.fillText("0", pad.left - 7, cy);
      ctx.globalAlpha = 1;
    }

    // Center Crosshair Axes (X=0, Y=0)
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.left, pad.top, plotW, plotH);
    ctx.clip();
    ctx.strokeStyle = axisCol;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(cx, pad.top);
    ctx.lineTo(cx, plotBottom);
    ctx.moveTo(pad.left, cy);
    ctx.lineTo(plotRight, cy);
    ctx.stroke();
    ctx.restore();

    // Border around plot
    ctx.strokeStyle = gridCol;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.left, pad.top, plotW, plotH);

    // Quadrant Watermarks in 4 Corners
    const wmPadX = isMobile ? 10 : 16;
    const wmPadY = isMobile ? 10 : 14;
    const watermarks = [
      {
        title: "漲潮",
        sub: isMobile ? "買超＋加速" : "近5日買超・買盤加速",
        x: plotRight - wmPadX,
        y: pad.top + wmPadY,
        align: "right",
        base: "top",
        col: qColors.rising,
      },
      {
        title: "止跌",
        sub: isMobile ? "賣超＋收斂" : "近5日賣超・賣壓減輕",
        x: pad.left + wmPadX,
        y: pad.top + wmPadY,
        align: "left",
        base: "top",
        col: qColors.stabilizing,
      },
      {
        title: "降溫",
        sub: isMobile ? "買超＋趨緩" : "近5日買超・動能降溫",
        x: plotRight - wmPadX,
        y: plotBottom - wmPadY,
        align: "right",
        base: "bottom",
        col: qColors.cooling,
      },
      {
        title: "退潮",
        sub: isMobile ? "賣超＋加速" : "近5日賣超・賣壓擴大",
        x: pad.left + wmPadX,
        y: plotBottom - wmPadY,
        align: "left",
        base: "bottom",
        col: qColors.ebbing,
      },
    ];

    for (const wm of watermarks) {
      ctx.save();
      ctx.textAlign = wm.align;
      ctx.fillStyle = wm.col;
      ctx.globalAlpha = state.theme === "light" ? 0.82 : 0.88;
      ctx.font = `800 ${isMobile ? 15 : 19}px -apple-system, BlinkMacSystemFont, sans-serif`;
      if (wm.base === "top") {
        ctx.textBaseline = "top";
        ctx.fillText(wm.title, wm.x, wm.y);
        ctx.font = `600 ${isMobile ? 10 : 11.5}px -apple-system, BlinkMacSystemFont, sans-serif`;
        ctx.globalAlpha = 0.65;
        ctx.fillText(wm.sub, wm.x, wm.y + (isMobile ? 18 : 23));
      } else {
        ctx.textBaseline = "bottom";
        ctx.font = `600 ${isMobile ? 10 : 11.5}px -apple-system, BlinkMacSystemFont, sans-serif`;
        ctx.globalAlpha = 0.65;
        ctx.fillText(wm.sub, wm.x, wm.y);
        ctx.font = `800 ${isMobile ? 15 : 19}px -apple-system, BlinkMacSystemFont, sans-serif`;
        ctx.globalAlpha = state.theme === "light" ? 0.82 : 0.88;
        ctx.fillText(wm.title, wm.x, wm.y - (isMobile ? 14 : 16));
      }
      ctx.restore();
    }

    // Axis Titles
    ctx.fillStyle = textCol;
    ctx.globalAlpha = 0.82;
    ctx.font = `600 ${isMobile ? 10.5 : 11.5}px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    const xAxisCaption = isMobile
      ? `← 賣超 ｜ X軸：近5日${INVESTOR_NAMES[state.investor]}（億元） ｜ 買超 →`
      : `← 淨賣超 ｜ X 軸：近 5 日${INVESTOR_NAMES[state.investor]}淨買賣超（億元） ｜ 淨買超 →`;
    ctx.fillText(xAxisCaption, pad.left + plotW / 2, height - 5);

    ctx.save();
    ctx.translate(14, pad.top + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText("Y 軸：資金加速程度（億元／日）", 0, 0);
    ctx.restore();
    ctx.globalAlpha = 1;

    // Clip to plot area for trails and bubbles
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.left, pad.top, plotW, plotH);
    ctx.clip();

    const invSeries = state.series[state.investor];
    const pos = state.animPos;
    const focusId = state.hoveredSectorId || state.activeDetailSectorId;
    const selectedList = state.raw.sectors.filter((s) => state.selectedSectors.has(s.id));

    // 1. Draw 15-Trading-Day Quadrant-Colored Fading Trails
    if (state.trailMode !== "none" && selectedList.length > 0) {
      const trailDays = state.raw.meta.trail_days || 15;
      const segCount = trailDays - 1;

      for (const sec of selectedList) {
        if (state.trailMode === "focus" && focusId !== sec.id) continue;
        const s = invSeries[sec.id];
        if (!s) continue;

        const isFocused = focusId === sec.id;
        const dimFactor = focusId && !isFocused ? 0.24 : 1.0;

        const pts = [];
        for (let step = segCount; step >= 0; step--) {
          const pIdx = Math.max(24, pos - step);
          pts.push(getInterpolatedPoint(s, pIdx));
        }

        for (let j = 0; j < pts.length - 1; j++) {
          const p1 = pts[j];
          const p2 = pts[j + 1];
          const ageRatio = (j + 1) / segCount;
          const alpha = (0.11 + 0.81 * Math.pow(ageRatio, 1.35)) * dimFactor;
          const lw = (1.3 + 1.8 * ageRatio) * (isFocused ? 1.25 : 1.0);

          const pieces = splitSegmentByQuadrants(p1.x, p1.y, p2.x, p2.y);
          for (const pc of pieces) {
            const qCol = qColors[pc.quad];
            ctx.strokeStyle = hexToRgba(qCol, Math.min(0.98, alpha));
            ctx.lineWidth = lw;
            ctx.lineCap = "round";
            ctx.beginPath();
            const steps = state.scaleMode === "sqrt" ? 3 : 1;
            for (let st = 0; st <= steps; st++) {
              const u = st / steps;
              const xv = pc.xa + (pc.xb - pc.xa) * u;
              const yv = pc.ya + (pc.yb - pc.ya) * u;
              const px = toPxX(xv);
              const py = toPxY(yv);
              if (st === 0) ctx.moveTo(px, py);
              else ctx.lineTo(px, py);
            }
            ctx.stroke();
          }

          const dotAlpha = (0.1 + 0.68 * Math.pow(j / segCount, 1.35)) * dimFactor;
          if (dotAlpha > 0.06) {
            ctx.fillStyle = hexToRgba(qColors[p1.quad], dotAlpha);
            ctx.beginPath();
            ctx.arc(toPxX(p1.x), toPxY(p1.y), isFocused ? 2.6 : 1.9, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    }

    // 2. Compute & Draw Bubbles
    const minR = isMobile ? 7.5 : 9;
    const maxR = isMobile ? 27 : 36;
    const maxSizeRef = Math.max(1, maxX / 1.12);

    const bubbles = [];
    for (const sec of selectedList) {
      const s = invSeries[sec.id];
      if (!s) continue;
      const pt = getInterpolatedPoint(s, pos);
      const absX = Math.abs(pt.x);
      const r = minR + (maxR - minR) * Math.sqrt(Math.min(1, absX / maxSizeRef));
      const cat = state.catMap.get(sec.category);
      const color = cat ? cat.color : "#94A3B8";
      bubbles.push({
        id: sec.id,
        name: sec.name,
        category: sec.category,
        color,
        xVal: pt.x,
        yVal: pt.y,
        quad: pt.quad,
        px: toPxX(pt.x),
        py: toPxY(pt.y),
        r,
      });
    }

    const drawOrder = [...bubbles].sort((a, b) => b.r - a.r);
    for (const b of drawOrder) {
      const isHovered = state.hoveredSectorId === b.id;
      const isDetail = state.activeDetailSectorId === b.id;
      const isFocused = isHovered || isDetail;
      const dimmed = focusId && !isFocused;

      ctx.save();
      if (isFocused) {
        ctx.shadowColor = b.color;
        ctx.shadowBlur = 16;
      }

      const fillAlpha = dimmed ? 0.32 : isFocused ? 0.94 : 0.8;
      ctx.fillStyle = hexToRgba(b.color, fillAlpha);
      ctx.beginPath();
      ctx.arc(b.px, b.py, b.r, 0, Math.PI * 2);
      ctx.fill();

      if (!dimmed) {
        const grad = ctx.createRadialGradient(
          b.px - b.r * 0.3,
          b.py - b.r * 0.3,
          b.r * 0.08,
          b.px,
          b.py,
          b.r
        );
        grad.addColorStop(0, "rgba(255,255,255,0.34)");
        grad.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(b.px, b.py, b.r, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.shadowBlur = 0;
      ctx.lineWidth = isFocused ? 2.8 : 1.4;
      ctx.strokeStyle = isFocused
        ? "#ffffff"
        : dimmed
          ? hexToRgba(b.color, 0.45)
          : "rgba(255,255,255,0.75)";
      ctx.stroke();

      if (isDetail) {
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = getCssColor("--accent");
        ctx.beginPath();
        ctx.arc(b.px, b.py, b.r + 4, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 3. Collision-Aware Bubble Labels
    if (state.showLabels && bubbles.length > 0) {
      ctx.font = `600 ${isMobile ? 10.5 : 11.5}px -apple-system, BlinkMacSystemFont, "PingFang TC", sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      const placedBoxes = [];
      const labelOrder = [...bubbles].sort((a, b) => {
        const af = a.id === focusId ? 1 : 0;
        const bf = b.id === focusId ? 1 : 0;
        if (af !== bf) return bf - af;
        return b.r - a.r;
      });

      for (const b of labelOrder) {
        const isFocused = b.id === focusId;
        if (focusId && !isFocused && isMobile && bubbles.length > 16) continue;

        const tw = ctx.measureText(b.name).width + 8;
        const th = isMobile ? 15 : 16;

        const candidates = [];
        if (b.r >= tw * 0.52) {
          candidates.push({ lx: b.px, ly: b.py, inside: true });
        }
        candidates.push(
          { lx: b.px, ly: b.py - b.r - th * 0.55, inside: false },
          { lx: b.px, ly: b.py + b.r + th * 0.55, inside: false },
          { lx: b.px + b.r + tw * 0.52, ly: b.py, inside: false },
          { lx: b.px - b.r - tw * 0.52, ly: b.py, inside: false }
        );

        let chosen = null;
        for (const cand of candidates) {
          const box = {
            x1: cand.lx - tw / 2,
            y1: cand.ly - th / 2,
            x2: cand.lx + tw / 2,
            y2: cand.ly + th / 2,
          };
          if (
            box.x1 < pad.left + 2 ||
            box.x2 > plotRight - 2 ||
            box.y1 < pad.top + 2 ||
            box.y2 > plotBottom - 2
          ) {
            continue;
          }
          const overlaps = placedBoxes.some(
            (pb) => !(box.x2 < pb.x1 || box.x1 > pb.x2 || box.y2 < pb.y1 || box.y1 > pb.y2)
          );
          if (!overlaps || isFocused) {
            chosen = { ...cand, box };
            break;
          }
        }

        if (chosen) {
          placedBoxes.push(chosen.box);
          const dimmed = focusId && !isFocused;
          ctx.save();
          ctx.globalAlpha = dimmed ? 0.35 : 0.96;
          if (!chosen.inside) {
            ctx.fillStyle =
              state.theme === "light" ? "rgba(255,255,255,0.82)" : "rgba(9,14,26,0.74)";
            ctx.beginPath();
            ctx.roundRect(chosen.box.x1, chosen.box.y1, tw, th, 4);
            ctx.fill();
          }
          ctx.fillStyle = chosen.inside ? "#ffffff" : textCol;
          if (chosen.inside) {
            ctx.shadowColor = "rgba(0,0,0,0.65)";
            ctx.shadowBlur = 3;
          }
          ctx.fillText(b.name, chosen.lx, chosen.ly + 0.5);
          ctx.restore();
        }
      }
    }

    ctx.restore(); // end clip
    ctx.restore(); // end dpr scale

    if (!exportBanner) {
      state.renderedBubbles = bubbles;
    }
  }

  function updateDateLabelsAndSummary() {
    if (!state.raw) return;
    const iso = state.raw.dates[state.currentDateIdx];
    const formatted = formatDateWithWeekday(iso);
    el.currentDateLabel.textContent = formatted;
    el.rankingDateLabel.textContent = formatted;
    el.dateSlider.value = String(state.currentDateIdx);
    updateQuadrantSummary();
    renderRotationRadar();
  }

  function updateQuadrantSummary() {
    if (!state.raw) return;
    const invSeries = state.series[state.investor];
    const idx = state.currentDateIdx;
    const counts = { rising: 0, stabilizing: 0, cooling: 0, ebbing: 0 };
    for (const sid of state.selectedSectors) {
      const s = invSeries[sid];
      if (s) counts[s.quad[idx]]++;
    }
    el.quadrantCounts.innerHTML = `
      <span class="q-count-pill q-rising">漲潮 ${counts.rising}</span>
      <span class="q-count-pill q-stabilizing">止跌 ${counts.stabilizing}</span>
      <span class="q-count-pill q-cooling">降溫 ${counts.cooling}</span>
      <span class="q-count-pill q-ebbing">退潮 ${counts.ebbing}</span>
    `;
  }

  function findBubbleAt(clientX, clientY, isTouch = false) {
    const rect = el.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const padHit = isTouch ? 12 : 5;
    const minHit = isTouch ? 22 : 12;

    const candidates = [];
    for (const b of state.renderedBubbles) {
      const dx = x - b.px;
      const dy = y - b.py;
      const dist = Math.hypot(dx, dy);
      const hitR = Math.max(b.r + padHit, minHit);
      if (dist <= hitR) {
        candidates.push({ b, dist });
      }
    }
    if (candidates.length === 0) return null;
    candidates.sort((u, v) => {
      const insideU = u.dist <= u.b.r + 3 ? 1 : 0;
      const insideV = v.dist <= v.b.r + 3 ? 1 : 0;
      if (insideU !== insideV) return insideV - insideU;
      if (insideU && insideV) return u.b.r - v.b.r;
      return u.dist - v.dist;
    });
    return candidates[0].b;
  }

  function showTooltip(bubble, clientX, clientY) {
    if (!bubble) {
      el.chartTooltip.hidden = true;
      return;
    }
    const idx = state.currentDateIdx;
    const sec = state.sectorMap.get(bubble.id);
    const s = state.series[state.investor][bubble.id];
    const qInfo = QUADRANTS[s.quad[idx]];
    const qCol = getCssColor(qInfo.cssVar);
    const cons = getConsensusInfo(bubble.id, idx);
    const ret5 = state.sectorRet5[bubble.id][idx];
    const breadth = `${s.breadthBuy[idx]} / ${sec.stocks.length} 檔買超`;

    el.chartTooltip.innerHTML = `
      <div class="tt-head">
        <span class="tt-title"><i class="cat-dot" style="display:inline-block;background:${bubble.color};margin-right:6px;vertical-align:middle"></i>${bubble.name}</span>
        <span style="color:${qCol};font-weight:700">${qInfo.name}（${qInfo.desc}）</span>
      </div>
      <div class="tt-row"><span>大類 / 土洋：</span><strong>${bubble.category} ｜ ${cons.label}</strong></div>
      <div class="tt-row"><span>近 5 日淨流向 (X)：</span><strong class="${valClass(s.x5d[idx])}">${fmtYi(s.x5d[idx])}</strong></div>
      <div class="tt-row"><span>資金加速程度 (Y)：</span><strong class="${valClass(s.yAccel[idx])}">${fmtYi(s.yAccel[idx])}/日</strong></div>
      <div class="tt-row"><span>買超擴散度：</span><strong>${breadth}</strong></div>
      <div class="tt-row"><span>近 5 日平均漲跌：</span><strong class="${valClass(ret5)}">${fmtPct(ret5)}</strong></div>
      <div class="tt-hint">點擊泡泡查看下方成分股明細</div>
    `;
    el.chartTooltip.hidden = false;

    const cRect = el.canvasContainer.getBoundingClientRect();
    const ttW = el.chartTooltip.offsetWidth || 250;
    const ttH = el.chartTooltip.offsetHeight || 165;
    let left = clientX - cRect.left + 14;
    let top = clientY - cRect.top + 14;
    if (left + ttW > cRect.width - 8) left = clientX - cRect.left - ttW - 14;
    if (top + ttH > cRect.height - 8) top = clientY - cRect.top - ttH - 14;
    el.chartTooltip.style.left = `${Math.max(8, left)}px`;
    el.chartTooltip.style.top = `${Math.max(8, top)}px`;
  }

  function openSectorDetail(sectorId, scrollIntoViewOnMobile = false) {
    state.activeDetailSectorId = sectorId;
    if (!state.selectedSectors.has(sectorId)) {
      state.selectedSectors.add(sectorId);
      recomputeAxisDomain();
      el.chartEmptyOverlay.hidden = false;
      el.chartEmptyOverlay.hidden = state.selectedSectors.size > 0;
      updateQuadrantSummary();
    }
    renderTwoTierMenu();
    renderSectorDetail();
    renderRankingTable();
    requestDraw();

    if (scrollIntoViewOnMobile && window.innerWidth < 900) {
      el.sectorDetailCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }

  function renderSectorDetail() {
    const sid = state.activeDetailSectorId;
    if (!sid || !state.sectorMap.has(sid)) {
      el.detailPlaceholder.hidden = false;
      el.detailContent.hidden = true;
      return;
    }

    el.detailPlaceholder.hidden = true;
    el.detailContent.hidden = false;

    const sec = state.sectorMap.get(sid);
    const cat = state.catMap.get(sec.category);
    const catColor = cat ? cat.color : "#94A3B8";
    const idx = state.currentDateIdx;
    const isoDate = state.raw.dates[idx];
    const s = state.series[state.investor][sid];
    const qInfo = QUADRANTS[s.quad[idx]];
    const qCol = getCssColor(qInfo.cssVar);
    const cons = getConsensusInfo(sid, idx);
    const ret5 = state.sectorRet5[sid][idx];
    const buyCnt = s.breadthBuy[idx];

    el.detailCatPill.textContent = sec.category;
    el.detailCatPill.style.background = hexToRgba(catColor, 0.22);
    el.detailCatPill.style.color = catColor;
    el.detailCatPill.style.border = `1px solid ${hexToRgba(catColor, 0.6)}`;

    el.detailSectorName.textContent = sec.name;
    el.detailQuadPill.textContent = `${qInfo.name}（${qInfo.desc}）`;
    el.detailQuadPill.style.background = hexToRgba(qCol, 0.18);
    el.detailQuadPill.style.color = qCol;
    el.detailQuadPill.style.border = `1px solid ${hexToRgba(qCol, 0.55)}`;

    el.detailConsensusPill.textContent = cons.label;
    el.detailConsensusPill.className = `consensus-pill ${cons.cls}`;

    el.detailDateTag.textContent = formatDateWithWeekday(isoDate);

    el.detailMetricsGrid.innerHTML = `
      <div class="kpi-box">
        <div class="kpi-label">近 5 日${INVESTOR_NAMES[state.investor]} (X軸)</div>
        <div class="kpi-val ${valClass(s.x5d[idx])}">${fmtYi(s.x5d[idx])}</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-label">資金加速程度 (Y軸)</div>
        <div class="kpi-val ${valClass(s.yAccel[idx])}">${fmtYi(s.yAccel[idx])} / 日</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-label">當日淨買賣超</div>
        <div class="kpi-val ${valClass(s.daily[idx])}">${fmtYi(s.daily[idx])}</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-label">族群買超擴散度</div>
        <div class="kpi-val">${buyCnt} / ${sec.stocks.length} 檔 <span style="font-size:0.8rem;color:var(--text-secondary)">(${Math.round((buyCnt / sec.stocks.length) * 100)}%)</span></div>
      </div>
      <div class="kpi-box">
        <div class="kpi-label">板塊近 5 日平均漲跌</div>
        <div class="kpi-val ${valClass(ret5)}">${fmtPct(ret5)}</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-label">近5日日均 / 前20日日均</div>
        <div class="kpi-val" style="font-size:0.95rem">${fmtYi(s.avg5[idx], 1)} / ${fmtYi(s.avg20[idx], 1)}</div>
      </div>
    `;

    // Three Institutions 5D Breakdown Bars
    const f5 = state.series.f[sid].x5d[idx];
    const t5 = state.series.t[sid].x5d[idx];
    const d5 = state.series.d[sid].x5d[idx];
    const a5 = state.series.a[sid].x5d[idx];
    const maxInst = Math.max(0.01, Math.abs(f5), Math.abs(t5), Math.abs(d5), Math.abs(a5));

    const breakdownItems = [
      { label: "外資", val: f5 },
      { label: "投信", val: t5 },
      { label: "自營商", val: d5 },
      { label: "三大合計", val: a5 },
    ];
    el.detailInstiBars.innerHTML = breakdownItems
      .map((item) => {
        const pct = Math.min(50, (Math.abs(item.val) / maxInst) * 50);
        const left = item.val >= 0 ? 50 : 50 - pct;
        const col = item.val >= 0 ? "var(--tw-buy)" : "var(--tw-sell)";
        return `
          <div class="insti-bar-row">
            <span>${item.label}</span>
            <div class="dual-track">
              <div class="dual-fill" style="left:${left}%;width:${pct}%;background:${col}"></div>
            </div>
            <span class="num ${valClass(item.val)}">${fmtYi(item.val)}</span>
          </div>
        `;
      })
      .join("");

    // 15-day mini bar chart
    const start15 = Math.max(0, idx - 14);
    const sliceVals = [];
    for (let k = start15; k <= idx; k++) {
      sliceVals.push({ date: state.raw.dates[k], val: s.daily[k] });
    }
    const maxDaily15 = Math.max(0.01, ...sliceVals.map((o) => Math.abs(o.val)));
    el.detailMiniBars.innerHTML = sliceVals
      .map((o, i) => {
        const hPct = Math.max(4, (Math.abs(o.val) / maxDaily15) * 48);
        const topStyle = o.val >= 0 ? `bottom:50%;height:${hPct}%` : `top:50%;height:${hPct}%`;
        const col = o.val >= 0 ? "var(--tw-buy)" : "var(--tw-sell)";
        const shortD = i === 0 || i === sliceVals.length - 1 || i === 7 ? o.date.slice(5) : "";
        return `
          <div class="mini-bar-col" title="${o.date}：${fmtYi(o.val)}">
            <div class="mini-bar-track">
              <div class="mini-bar-zero"></div>
              <div class="mini-bar-rect" style="${topStyle};background:${col}"></div>
            </div>
            <span class="mini-bar-date">${shortD}</span>
          </div>
        `;
      })
      .join("");

    // Constituent Stocks Table
    el.detailStockCount.textContent = String(sec.stocks.length);
    const stockRows = sec.stocks.map((st) => {
      const sd = state.raw.stock_daily[st.code];
      const close = sd ? sd.c[idx] : null;
      const chg = sd ? sd.p[idx] : 0;
      const prevClose = close !== null && chg !== null ? close - chg : null;
      const chgPct = prevClose && prevClose > 0 ? (chg / prevClose) * 100 : 0;
      const ret5Pct = getStockRet5Pct(sd, idx);

      const day1 = sd ? sd[state.investor][idx] / 10000.0 : 0;
      let sumSel5 = 0,
        sumF5 = 0,
        sumT5 = 0,
        sumD5 = 0;
      if (sd) {
        for (let k = Math.max(0, idx - 4); k <= idx; k++) {
          sumSel5 += sd[state.investor][k] / 10000.0;
          sumF5 += sd.f[k] / 10000.0;
          sumT5 += sd.t[k] / 10000.0;
          sumD5 += sd.d[k] / 10000.0;
        }
      }
      return {
        code: st.code,
        name: st.name,
        market: st.market === "TPEX" ? "上櫃" : "上市",
        close: close ?? 0,
        chg,
        chgPct,
        ret5Pct,
        day1,
        day5: sumSel5,
        f5: sumF5,
        t5: sumT5,
        d5: sumD5,
      };
    });

    const maxStockAbs5 = Math.max(0.001, ...stockRows.map((r) => Math.abs(r.day5)));
    const { key: sk, dir: sdDir } = state.constSort;
    stockRows.sort((a, b) => {
      const va = a[sk];
      const vb = b[sk];
      const cmp = typeof va === "string" ? va.localeCompare(vb) : va - vb;
      return sdDir === "asc" ? cmp : -cmp;
    });

    el.constituentTbody.innerHTML = stockRows
      .map((r) => {
        const barW = Math.round((Math.abs(r.day5) / maxStockAbs5) * 100);
        const barCol = r.day5 >= 0 ? "var(--tw-buy)" : "var(--tw-sell)";
        return `
          <tr class="clickable-stock-row" data-stock-code="${r.code}" title="點擊查看 ${r.code} ${r.name} 本益比河流、營收、EPS 與新聞">
            <td><strong>${r.code}</strong> ${r.name}<span class="mkt-tag">${r.market}</span><span class="stock-open-badge">診斷 ↗</span></td>
            <td class="num">${r.close ? r.close.toFixed(2) : "--"}</td>
            <td class="num ${valClass(r.chg)}">${r.close ? fmtPct(r.chgPct) : "--"}</td>
            <td class="num ${valClass(r.ret5Pct)}">${r.close ? fmtPct(r.ret5Pct) : "--"}</td>
            <td class="num ${valClass(r.day1)}">${fmtYi(r.day1)}</td>
            <td class="num ${valClass(r.day5)}">${fmtYi(r.day5)}</td>
            <td class="num ${valClass(r.f5)}">${fmtYi(r.f5)}</td>
            <td class="num ${valClass(r.t5)}">${fmtYi(r.t5)}</td>
            <td class="num ${valClass(r.d5)}">${fmtYi(r.d5)}</td>
            <td>
              <div class="share-bar-wrap">
                <div class="share-bar-fill" style="width:${barW}%;background:${barCol}"></div>
              </div>
            </td>
          </tr>
        `;
      })
      .join("");
  }

  function collectRankingRows() {
    if (!state.raw) return [];
    const idx = state.currentDateIdx;
    const invSeries = state.series[state.investor];
    const qFilter = state.rankSearch.trim().toLowerCase();

    const rows = [];
    for (const sec of state.raw.sectors) {
      if (state.rankOnlySelected && !state.selectedSectors.has(sec.id)) continue;
      if (qFilter) {
        const matchSec =
          sec.name.toLowerCase().includes(qFilter) || sec.category.toLowerCase().includes(qFilter);
        const matchStock = sec.stocks.some(
          (st) => st.code.includes(qFilter) || st.name.toLowerCase().includes(qFilter)
        );
        if (!matchSec && !matchStock) continue;
      }

      const s = invSeries[sec.id];
      const x5 = s.x5d[idx];
      const ya = s.yAccel[idx];
      const qKey = s.quad[idx];
      const cons = getConsensusInfo(sec.id, idx);
      const buyCnt = s.breadthBuy[idx];
      const totCnt = sec.stocks.length;
      const ret5Pct = state.sectorRet5[sec.id][idx];

      let topStock = null;
      let bestScore = -Infinity;
      for (const st of sec.stocks) {
        const sd = state.raw.stock_daily[st.code];
        if (!sd) continue;
        let sum5 = 0;
        for (let k = Math.max(0, idx - 4); k <= idx; k++) {
          sum5 += sd[state.investor][k] / 10000.0;
        }
        const score = x5 >= 0 ? sum5 : -sum5;
        if (score > bestScore) {
          bestScore = score;
          topStock = { code: st.code, name: st.name, val: sum5 };
        }
      }

      rows.push({
        id: sec.id,
        name: sec.name,
        category: sec.category,
        quadrant: QUADRANTS[qKey].name,
        qKey,
        consensus: cons.order,
        consInfo: cons,
        x5d: x5,
        yAccel: ya,
        day1: s.daily[idx],
        avg5: s.avg5[idx],
        avg20: s.avg20[idx],
        buyCnt,
        totCnt,
        breadthRatio: buyCnt / totCnt,
        ret5Pct,
        topStock,
      });
    }

    const { key: rk, dir: rDir } = state.rankSort;
    rows.sort((a, b) => {
      const va = a[rk];
      const vb = b[rk];
      const cmp = typeof va === "string" ? va.localeCompare(vb, "zh-Hant") : va - vb;
      return rDir === "asc" ? cmp : -cmp;
    });

    return rows;
  }

  function renderRankingTable() {
    if (!state.raw) return;
    const rows = collectRankingRows();

    if (rows.length === 0) {
      el.rankingTbody.innerHTML = `<tr><td colspan="11" style="text-align:center;color:var(--text-secondary);padding:20px">無符合篩選條件的板塊</td></tr>`;
      return;
    }

    el.rankingTbody.innerHTML = rows
      .map((r, i) => {
        const cat = state.catMap.get(r.category);
        const catCol = cat ? cat.color : "#94A3B8";
        const qInfo = QUADRANTS[r.qKey];
        const qCol = getCssColor(qInfo.cssVar);
        const isSelRow = state.activeDetailSectorId === r.id;
        const topHtml = r.topStock
          ? `<span class="top-stock-link" data-top-stock="${r.topStock.code}" title="點擊查看 ${r.topStock.name}(${r.topStock.code}) 個股診斷">${r.topStock.name}(${r.topStock.code})</span> <span class="${valClass(r.topStock.val)}">${fmtYi(r.topStock.val, 1)}</span>`
          : "--";
        return `
          <tr data-sec-id="${r.id}" class="${isSelRow ? "selected-row" : ""}">
            <td>${i + 1}</td>
            <td><strong>${r.name}</strong></td>
            <td><span style="display:inline-flex;align-items:center;gap:5px"><i class="cat-dot" style="background:${catCol}"></i>${r.category}</span></td>
            <td><span style="color:${qCol};font-weight:700">${qInfo.name}</span></td>
            <td><span class="cons-tag ${r.consInfo.cls}">${r.consInfo.label}</span></td>
            <td class="num ${valClass(r.x5d)}">${fmtYi(r.x5d)}</td>
            <td class="num ${valClass(r.yAccel)}">${fmtYi(r.yAccel)}/日</td>
            <td class="num ${valClass(r.day1)}">${fmtYi(r.day1)}</td>
            <td class="num">${r.buyCnt}/${r.totCnt} 檔</td>
            <td class="num ${valClass(r.ret5Pct)}">${fmtPct(r.ret5Pct)}</td>
            <td>${topHtml}</td>
          </tr>
        `;
      })
      .join("");
  }

  function exportPng() {
    if (!state.raw) return;
    drawBubbleChart(true);
    const iso = state.raw.dates[state.currentDateIdx];
    const link = document.createElement("a");
    link.download = `台股法人四象限_${INVESTOR_NAMES[state.investor]}_${iso}.png`;
    link.href = el.canvas.toDataURL("image/png");
    link.click();
    drawBubbleChart(false);
  }

  function exportCsv() {
    if (!state.raw) return;
    const iso = state.raw.dates[state.currentDateIdx];
    const invLabel = INVESTOR_NAMES[state.investor];
    const rows = collectRankingRows();
    const headers = [
      "日期",
      "籌碼口徑",
      "排名",
      "板塊名稱",
      "大類",
      "象限",
      "土洋動態",
      "近5日淨買賣超(億元)",
      "資金加速程度(億元/日)",
      "當日淨買賣超(億元)",
      "買超擴散度",
      "近5日平均漲跌(%)",
      "領頭成分股",
    ];
    const lines = [headers.join(",")];
    rows.forEach((r, idx) => {
      const topStr = r.topStock ? `${r.topStock.name}(${r.topStock.code})` : "";
      lines.push(
        [
          iso,
          invLabel,
          idx + 1,
          `"${r.name}"`,
          `"${r.category}"`,
          r.quadrant,
          `"${r.consInfo.label}"`,
          r.x5d.toFixed(2),
          r.yAccel.toFixed(2),
          r.day1.toFixed(2),
          `"${r.buyCnt}/${r.totCnt}"`,
          r.ret5Pct.toFixed(2),
          `"${topStr}"`,
        ].join(",")
      );
    });
    const csvBlob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(csvBlob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `台股板塊資金流向排行_${invLabel}_${iso}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // Smooth Playback
  function setDateIndex(newIdx) {
    const maxIdx = state.raw.dates.length - 1;
    const clamped = Math.max(state.sliderStartIdx, Math.min(maxIdx, newIdx));
    state.currentDateIdx = clamped;
    state.animPos = clamped;
    updateDateLabelsAndSummary();
    requestDraw();
    if (state.activeDetailSectorId) renderSectorDetail();
    renderRankingTable();
  }

  function stopPlayback() {
    state.isPlaying = false;
    if (state.playTimerReq) {
      cancelAnimationFrame(state.playTimerReq);
      state.playTimerReq = null;
    }
    state.animPos = state.currentDateIdx;
    el.btnPlay.classList.remove("playing");
    el.playIcon.textContent = "▶";
    el.playText.textContent = "播放";
    requestDraw();
  }

  function startPlayback() {
    if (!state.raw) return;
    const maxIdx = state.raw.dates.length - 1;
    if (state.currentDateIdx >= maxIdx) {
      state.currentDateIdx = state.sliderStartIdx;
      state.animPos = state.sliderStartIdx;
      updateDateLabelsAndSummary();
    }
    state.isPlaying = true;
    state.lastFrameTs = performance.now();
    el.btnPlay.classList.add("playing");
    el.playIcon.textContent = "⏸";
    el.playText.textContent = "暫停";

    const tick = (now) => {
      if (!state.isPlaying) return;
      const dtMs = Math.min(100, now - state.lastFrameTs);
      state.lastFrameTs = now;

      state.animPos += dtMs / state.msPerDay;
      const maxI = state.raw.dates.length - 1;

      if (state.animPos >= maxI) {
        state.animPos = maxI;
        state.currentDateIdx = maxI;
        updateDateLabelsAndSummary();
        if (state.activeDetailSectorId) renderSectorDetail();
        renderRankingTable();
        stopPlayback();
        return;
      }

      const roundedIdx = Math.round(state.animPos);
      if (roundedIdx !== state.currentDateIdx) {
        state.currentDateIdx = roundedIdx;
        updateDateLabelsAndSummary();
        if (state.activeDetailSectorId) renderSectorDetail();
        renderRankingTable();
      }
      drawBubbleChart();
      state.playTimerReq = requestAnimationFrame(tick);
    };

    state.playTimerReq = requestAnimationFrame(tick);
  }

  function updateInvestorTextLabels() {
    const invLabel = INVESTOR_NAMES[state.investor];
    document.querySelectorAll(".js-inv-name").forEach((node) => {
      node.textContent = invLabel;
    });
  }

  function bindEvents() {
    el.btnThemeToggle.addEventListener("click", () => {
      applyTheme(state.theme === "dark" ? "light" : "dark");
    });

    el.btnExportPng.addEventListener("click", exportPng);
    el.btnExportCsv.addEventListener("click", exportCsv);

    // Rotation Radar Chip Click
    el.rotationRadarList.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-radar-sec]");
      if (!btn) return;
      openSectorDetail(btn.dataset.radarSec, true);
    });

    // Quick Filter Bar
    el.quickFilterBar.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-qf]");
      if (!btn) return;
      applyQuickFilter(btn.dataset.qf);
    });

    // Investor switch
    el.investorTabs.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-investor]");
      if (!btn) return;
      const inv = btn.dataset.investor;
      if (inv === state.investor) return;
      state.investor = inv;
      el.investorTabs.querySelectorAll(".seg-btn").forEach((b) => {
        const on = b.dataset.investor === inv;
        b.classList.toggle("active", on);
        b.setAttribute("aria-selected", String(on));
      });
      updateInvestorTextLabels();
      recomputeAxisDomain();
      updateQuadrantSummary();
      renderRotationRadar();
      requestDraw();
      if (state.activeDetailSectorId) renderSectorDetail();
      renderRankingTable();
    });

    // Scale toggle
    el.btnScaleSqrt.addEventListener("click", () => {
      state.scaleMode = "sqrt";
      el.btnScaleSqrt.classList.add("active");
      el.btnScaleLinear.classList.remove("active");
      requestDraw();
    });
    el.btnScaleLinear.addEventListener("click", () => {
      state.scaleMode = "linear";
      el.btnScaleLinear.classList.add("active");
      el.btnScaleSqrt.classList.remove("active");
      requestDraw();
    });

    // Trail mode toggle
    for (const btn of [el.btnTrailAll, el.btnTrailFocus, el.btnTrailNone]) {
      btn.addEventListener("click", () => {
        state.trailMode = btn.dataset.trail;
        [el.btnTrailAll, el.btnTrailFocus, el.btnTrailNone].forEach((b) =>
          b.classList.toggle("active", b === btn)
        );
        requestDraw();
      });
    }

    el.btnLabelsToggle.addEventListener("click", () => {
      state.showLabels = !state.showLabels;
      el.btnLabelsToggle.classList.toggle("active", state.showLabels);
      requestDraw();
    });

    // Playback & Date Slider
    el.btnPlay.addEventListener("click", () => {
      if (state.isPlaying) stopPlayback();
      else startPlayback();
    });

    el.btnPrevDay.addEventListener("click", () => {
      stopPlayback();
      setDateIndex(state.currentDateIdx - 1);
    });

    el.btnNextDay.addEventListener("click", () => {
      stopPlayback();
      setDateIndex(state.currentDateIdx + 1);
    });

    el.playSpeed.addEventListener("change", () => {
      state.msPerDay = Number(el.playSpeed.value) || 520;
    });

    el.dateSlider.addEventListener("input", () => {
      stopPlayback();
      setDateIndex(Number(el.dateSlider.value));
    });

    // Select All / Clear All
    el.btnSelectAll.addEventListener("click", () => {
      state.raw.sectors.forEach((s) => state.selectedSectors.add(s.id));
      onSelectionChanged();
    });
    el.btnClearAll.addEventListener("click", () => {
      state.selectedSectors.clear();
      onSelectionChanged();
    });

    // Zoom & Pan controls
    const zoomBy = (factor) => {
      const nextZ = Math.max(0.75, Math.min(5.0, state.view.zoom * factor));
      const ratio = nextZ / state.view.zoom;
      state.view.zoom = nextZ;
      state.view.panX *= ratio;
      state.view.panY *= ratio;
      requestDraw();
    };
    el.btnZoomIn.addEventListener("click", () => zoomBy(1.3));
    el.btnZoomOut.addEventListener("click", () => zoomBy(1 / 1.3));
    el.btnZoomReset.addEventListener("click", () => {
      state.view = { zoom: 1.0, panX: 0, panY: 0 };
      requestDraw();
    });

    el.canvas.addEventListener(
      "wheel",
      (e) => {
        if (!e.ctrlKey && Math.abs(e.deltaY) < 4) return;
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        zoomBy(factor);
      },
      { passive: false }
    );

    el.canvas.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      state.isDraggingCanvas = true;
      state.dragMoved = false;
      state.dragStart = {
        x: e.clientX,
        y: e.clientY,
        panX: state.view.panX,
        panY: state.view.panY,
      };
    });

    window.addEventListener("mouseup", () => {
      state.isDraggingCanvas = false;
    });

    // Canvas Hover, Drag-Pan & Click
    el.canvas.addEventListener("mousemove", (e) => {
      if (state.isDraggingCanvas) {
        const dx = e.clientX - state.dragStart.x;
        const dy = e.clientY - state.dragStart.y;
        if (Math.hypot(dx, dy) > 4) {
          state.dragMoved = true;
          state.view.panX = state.dragStart.panX + dx;
          state.view.panY = state.dragStart.panY + dy;
          el.canvas.style.cursor = "grabbing";
          el.chartTooltip.hidden = true;
          requestDraw();
          return;
        }
      }

      const hit = findBubbleAt(e.clientX, e.clientY, false);
      const newHover = hit ? hit.id : null;
      el.canvas.style.cursor = hit ? "pointer" : state.view.zoom > 1.02 ? "grab" : "crosshair";
      if (newHover !== state.hoveredSectorId) {
        state.hoveredSectorId = newHover;
        requestDraw();
      }
      showTooltip(hit, e.clientX, e.clientY);
    });

    el.canvas.addEventListener("mouseleave", () => {
      if (state.hoveredSectorId !== null) {
        state.hoveredSectorId = null;
        requestDraw();
      }
      el.chartTooltip.hidden = true;
    });

    el.canvas.addEventListener("click", (e) => {
      if (state.dragMoved) {
        state.dragMoved = false;
        return;
      }
      const isTouch = window.matchMedia("(pointer: coarse)").matches;
      const hit = findBubbleAt(e.clientX, e.clientY, isTouch);
      if (hit) {
        openSectorDetail(hit.id, true);
      }
    });

    // Detail close
    el.btnCloseDetail.addEventListener("click", () => {
      state.activeDetailSectorId = null;
      renderTwoTierMenu();
      renderSectorDetail();
      renderRankingTable();
      requestDraw();
    });

    // Constituent table row click -> Open Individual Stock Deep-Dive Modal
    el.constituentTbody.addEventListener("click", (e) => {
      const tr = e.target.closest("tr[data-stock-code]");
      if (!tr || typeof window.openStockModal !== "function") return;
      const code = tr.dataset.stockCode;
      const sec = state.sectorMap.get(state.activeDetailSectorId);
      const peers = sec ? sec.stocks : null;
      window.openStockModal(code, peers, false);
    });

    // Quick stock search form in top header (supports code or stock name!)
    const quickForm = document.getElementById("quickStockForm");
    const quickInput = document.getElementById("quickStockInput");
    if (quickForm && quickInput) {
      quickForm.addEventListener("submit", (e) => {
        e.preventDefault();
        const q = quickInput.value.trim();
        if (!q || typeof window.openStockModal !== "function") return;
        let targetCode = q;
        if (state.raw) {
          for (const sec of state.raw.sectors) {
            const found = sec.stocks.find(
              (st) => st.code.toLowerCase() === q.toLowerCase() || st.name.includes(q)
            );
            if (found) {
              targetCode = found.code;
              window.openStockModal(targetCode, sec.stocks, false);
              quickInput.blur();
              return;
            }
          }
        }
        window.openStockModal(targetCode, null, false);
        quickInput.blur();
      });
    }

    // Constituent table sorting
    el.constituentTable.querySelector("thead").addEventListener("click", (e) => {
      const th = e.target.closest("th[data-csort]");
      if (!th) return;
      const key = th.dataset.csort;
      if (state.constSort.key === key) {
        state.constSort.dir = state.constSort.dir === "desc" ? "asc" : "desc";
      } else {
        state.constSort.key = key;
        state.constSort.dir = key === "code" ? "asc" : "desc";
      }
      el.constituentTable.querySelectorAll("th[data-csort]").forEach((node) => {
        const base = node.textContent.replace(/[↑↓]\s*$/, "").trim();
        if (node === th) {
          node.classList.add("active-sort");
          node.textContent = `${base} ${state.constSort.dir === "desc" ? "↓" : "↑"}`;
        } else {
          node.classList.remove("active-sort");
          node.textContent = base;
        }
      });
      renderSectorDetail();
    });

    // Ranking table controls & sorting & row click
    el.chkRankOnlySelected.addEventListener("change", () => {
      state.rankOnlySelected = el.chkRankOnlySelected.checked;
      renderRankingTable();
    });

    el.rankSearchInput.addEventListener("input", () => {
      state.rankSearch = el.rankSearchInput.value;
      renderRankingTable();
    });

    el.rankingTable.querySelector("thead").addEventListener("click", (e) => {
      const th = e.target.closest("th[data-rsort]");
      if (!th) return;
      const key = th.dataset.rsort;
      if (state.rankSort.key === key) {
        state.rankSort.dir = state.rankSort.dir === "desc" ? "asc" : "desc";
      } else {
        state.rankSort.key = key;
        state.rankSort.dir =
          key === "name" || key === "category" || key === "consensus" ? "asc" : "desc";
      }
      el.rankingTable.querySelectorAll("th[data-rsort]").forEach((node) => {
        const base = node.textContent.replace(/[↑↓]\s*$/, "").trim();
        if (node === th) {
          node.classList.add("active-sort");
          node.textContent = `${base} ${state.rankSort.dir === "desc" ? "↓" : "↑"}`;
        } else {
          node.classList.remove("active-sort");
          node.textContent = base;
        }
      });
      renderRankingTable();
    });

    el.rankingTbody.addEventListener("click", (e) => {
      const topLink = e.target.closest("[data-top-stock]");
      if (topLink && typeof window.openStockModal === "function") {
        e.stopPropagation();
        const tr = topLink.closest("tr[data-sec-id]");
        const sec = tr ? state.sectorMap.get(tr.dataset.secId) : null;
        window.openStockModal(topLink.dataset.topStock, sec ? sec.stocks : null, false);
        return;
      }
      const tr = e.target.closest("tr[data-sec-id]");
      if (!tr) return;
      const sid = tr.dataset.secId;
      openSectorDetail(sid, true);
    });

    window.addEventListener("resize", () => requestDraw());

    el.btnRefreshNow.addEventListener("click", async () => {
      el.btnRefreshNow.disabled = true;
      el.btnRefreshNow.textContent = "更新中…";
      try {
        const resp = await fetch("/api/refresh", { method: "POST" });
        const res = await resp.json();
        if (res.ok) {
          await loadData(true);
        } else {
          alert(`更新失敗：${res.error || "未知錯誤"}`);
        }
      } catch (err) {
        alert(`無法連線本機更新服務：${err.message}`);
      } finally {
        el.btnRefreshNow.disabled = false;
        el.btnRefreshNow.textContent = "↻ 立即更新";
      }
    });
  }

  async function checkLocalApi() {
    try {
      const resp = await fetch("/api/status", { cache: "no-store" });
      if (resp.ok) {
        el.btnRefreshNow.hidden = false;
      }
    } catch (_) {
      // Static mode
    }
  }

  async function loadData(preserveSelection = false) {
    const resp = await fetch(`./data/market_flow.json?t=${Date.now()}`);
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} 無法讀取 market_flow.json`);
    }
    const data = await resp.json();
    state.raw = data;
    window.__TW_MARKET_FLOW__ = data;
    buildSeriesCache(data);

    if (!preserveSelection) {
      state.selectedSectors = new Set(data.sectors.map((s) => s.id));
    }

    const startIdx = Math.max(24, data.meta.slider_start_idx || 24);
    const maxIdx = data.dates.length - 1;
    state.sliderStartIdx = startIdx;
    state.currentDateIdx = maxIdx;
    state.animPos = maxIdx;

    el.latestDateBadge.textContent = `最新交易日：${data.meta.latest_date}`;
    el.updatedAtBadge.textContent = `更新：${data.meta.updated_at}`;
    el.dateSlider.min = String(startIdx);
    el.dateSlider.max = String(maxIdx);
    el.dateSlider.value = String(maxIdx);
    el.sliderMinDate.textContent = data.dates[startIdx];
    el.sliderMaxDate.textContent = data.dates[maxIdx];

    renderCategoryLegend();
    renderTwoTierMenu();
    recomputeAxisDomain();
    updateDateLabelsAndSummary();
    renderSectorDetail();
    renderRankingTable();
    requestDraw();
  }

  async function init() {
    applyTheme(state.theme);
    bindEvents();
    checkLocalApi();
    try {
      await loadData(false);
    } catch (err) {
      el.currentDateLabel.textContent = "資料載入失敗";
      el.chartEmptyOverlay.hidden = false;
      el.chartEmptyOverlay.textContent = `尚無資料或載入失敗（${err.message}），請先執行 python3 scripts/update_data.py`;
    }
  }

  init();
})();
