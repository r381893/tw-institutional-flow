(() => {
  "use strict";

  const BAND_DEFS = [
    { key: "p2", sd: 2, label: "+2SD (極樂觀)", color: "#ef4444" },
    { key: "p1", sd: 1, label: "+1SD (樂觀)", color: "#f59e0b" },
    { key: "mean", sd: 0, label: "Mean (歷史平均PE)", color: "#94a3b8" },
    { key: "m1", sd: -1, label: "-1SD (悲觀)", color: "#22c55e" },
    { key: "m2", sd: -2, label: "-2SD (極悲觀)", color: "#10b981" },
  ];

  const mState = {
    code: null,
    data: null,
    peerContext: null,
    activeTab: "valuation",
    valType: "river", // 'river' | 'pe_line'
    valFreq: "W", // 'D' | 'W'
    valYears: 2, // 1 | 2 | 3 | 5
    techMode: "kline", // 'kline' | 'intraday' | 'inst_flow'
    kRangeYears: 1, // 0.25 | 0.5 | 1 | 3 | 5
    kFreq: "D", // 'D' | 'W' | 'M'
    subInd: "vol", // 'vol' | 'kd' | 'macd' | 'rsi'
    techHoverIdx: null,
    techRenderCache: null,
    newsFilter: "",
    valPlotPoints: [],
    valPlotGeom: null,
  };

  const dom = {
    overlay: document.getElementById("stockModalOverlay"),
    dialog: document.getElementById("stockModalDialog"),
    stockName: document.getElementById("smStockName"),
    stockSymbol: document.getElementById("smStockSymbol"),
    sectorTags: document.getElementById("smSectorTags"),
    peersBar: document.getElementById("smPeersBar"),
    btnRefresh: document.getElementById("btnSmRefresh"),
    btnClose: document.getElementById("smCloseBtn") || document.getElementById("btnSmClose"),
    loadingState: document.getElementById("smLoadingState"),
    loadingText: document.getElementById("smLoadingText"),
    bodyContent: document.getElementById("smBodyContent"),
    valCard: document.getElementById("smValuationCard"),
    valRangeLabel: document.getElementById("smValRangeLabel"),
    valHeadline: document.getElementById("smValHeadline"),
    valDesc: document.getElementById("smValDesc"),
    valKvList: document.getElementById("smValKvList"),
    qualCard: document.getElementById("smQualityCard"),
    marketTag: document.getElementById("smMarketTag"),
    qualHeadline: document.getElementById("smQualHeadline"),
    qualDesc: document.getElementById("smQualDesc"),
    qualKvList: document.getElementById("smQualKvList"),
    quoteKvList: document.getElementById("smQuoteKvList"),
    analystText: document.getElementById("smAnalystText"),
    tabsNav: document.getElementById("smTabsNav"),
    panelVal: document.getElementById("smPanelValuation"),
    panelFund: document.getElementById("smPanelFundamentals"),
    panelNews: document.getElementById("smPanelNews"),
    panelChips: document.getElementById("smPanelChips"),
    valChartType: document.getElementById("smValChartType"),
    valFreq: document.getElementById("smValFreq"),
    valYears: document.getElementById("smValYears"),
    valLegend: document.getElementById("smValLegend"),
    valCanvas: document.getElementById("smValuationCanvas"),
    valTooltip: document.getElementById("smValTooltip"),
    peBandsGrid: document.getElementById("smPeBandsGrid"),
    epsCanvas: document.getElementById("smEpsCanvas"),
    revCanvas: document.getElementById("smRevCanvas"),
    quarterTbody: document.getElementById("smQuarterTbody"),
    monthRevTbody: document.getElementById("smMonthRevTbody"),
    newsFilterBar: document.getElementById("smNewsFilterBar"),
    newsList: document.getElementById("smNewsList"),
    techViewMode: document.getElementById("smTechViewMode"),
    klineControls: document.getElementById("smKlineControls"),
    klineRange: document.getElementById("smKlineRange"),
    klineFreq: document.getElementById("smKlineFreq"),
    subIndicator: document.getElementById("smSubIndicator"),
    techReadout: document.getElementById("smTechReadout"),
    chipsKpis: document.getElementById("smChipsKpis"),
    chipsCanvas: document.getElementById("smChipsCanvas"),
    chipsTbody: document.getElementById("smChipsTbody"),
  };

  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function fmtNum(v, d = 2, suffix = "") {
    if (v === null || v === undefined || Number.isNaN(v)) return "--";
    return `${Number(v).toFixed(d)}${suffix}`;
  }

  function fmtSigned(v, d = 2, suffix = "") {
    if (v === null || v === undefined || Number.isNaN(v)) return "--";
    const num = Number(v);
    const sgn = num > 0.0005 ? "+" : "";
    return `${sgn}${num.toFixed(d)}${suffix}`;
  }

  function vCls(v) {
    if (v === null || v === undefined) return "val-zero";
    if (v > 0.0005) return "val-pos";
    if (v < -0.0005) return "val-neg";
    return "val-zero";
  }

  function getIsoWeekKey(isoDate) {
    const [y, m, d] = isoDate.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    const dayNum = dt.getUTCDay() || 7;
    dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil(((dt - yearStart) / 86400000 + 1) / 7);
    return `${dt.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
  }

  function sliceAndResampleSeries(series, years, freq) {
    if (!series || series.length === 0) return [];
    const lastDate = series[series.length - 1].d;
    const [ly, lm, ld] = lastDate.split("-").map(Number);
    const cutoff = new Date(ly - years, lm - 1, ld).toISOString().slice(0, 10);
    const filtered = series.filter((pt) => pt.d >= cutoff);

    if (freq === "D") return filtered;
    const weekMap = new Map();
    for (const pt of filtered) {
      weekMap.set(getIsoWeekKey(pt.d), pt);
    }
    return Array.from(weekMap.values());
  }

  function computePeStats(points, quote) {
    const rawPes = points
      .map((p) => p.pe)
      .filter((v) => v !== null && v !== undefined && v > 0 && v < 250);

    if (rawPes.length < 5) return { valid: false };

    const sorted = [...rawPes].sort((a, b) => a - b);
    const loIdx = Math.floor(sorted.length * 0.1);
    const hiIdx = Math.max(loIdx + 2, Math.ceil(sorted.length * 0.9));
    const trimmed = sorted.slice(loIdx, hiIdx);

    const mean = trimmed.reduce((acc, v) => acc + v, 0) / trimmed.length;
    const variance = trimmed.reduce((acc, v) => acc + (v - mean) ** 2, 0) / trimmed.length;
    const sd = Math.max(0.4, Math.sqrt(variance));

    const minPe = sorted[0];
    const maxPe = sorted[sorted.length - 1];
    const curPe = quote.current_pe || points[points.length - 1]?.pe || null;

    const floorPe = Math.max(1.0, minPe * 0.65);
    const bandMultiples = {
      p2: mean + 2 * sd,
      p1: mean + 1 * sd,
      mean: mean,
      m1: Math.max(floorPe + 0.3, mean - 1 * sd),
      m2: Math.max(floorPe, mean - 2 * sd),
    };

    let zScore = null;
    let percentile = null;
    if (curPe && curPe > 0) {
      zScore = (curPe - mean) / sd;
      const below = sorted.filter((v) => v <= curPe).length;
      percentile = Math.round((below / sorted.length) * 100);
    }

    return { valid: true, mean, sd, minPe, maxPe, curPe, zScore, percentile, bandMultiples };
  }

  function classifyValuationStatus(stats, years, quote) {
    if (!stats.valid || !stats.curPe) {
      const pbTxt = quote.pbr ? `目前股價淨值比為 ${quote.pbr.toFixed(2)}x` : "近期處於虧損或無有效本益比";
      return {
        zoneClass: "zone-fair",
        color: "#94a3b8",
        headline: "改看淨值比",
        desc: `${pbTxt}，因近四季累計 EPS 為負或資料不足，建議改以股價淨值比（P/B）與營收轉折評估。`,
      };
    }

    const z = stats.zScore ?? 0;
    const cur = stats.curPe.toFixed(1);
    const avg = stats.mean.toFixed(1);

    if (z <= -1.25) {
      return {
        zoneClass: "zone-cheap",
        color: "#10b981",
        headline: "價值低估",
        desc: `當前本益比 ${cur}x 明顯低於近 ${years} 年平均本益比 ${avg}x（${z.toFixed(1)}SD），處於歷史價值偏低區間。`,
      };
    }
    if (z <= -0.35) {
      return {
        zoneClass: "zone-cheap",
        color: "#22c55e",
        headline: "合理偏低",
        desc: `當前本益比為 ${cur}x，低於近 ${years} 年平均均值 ${avg}x（約 ${z.toFixed(1)}SD 附近），屬於相對穩健區間。`,
      };
    }
    if (z < 0.55) {
      return {
        zoneClass: "zone-fair",
        color: "#38bdf8",
        headline: "合理區間",
        desc: `當前本益比為 ${cur}x，貼近近 ${years} 年歷史平均本益比 ${avg}x，評價處於歷史中位水準。`,
      };
    }
    if (z < 1.45) {
      return {
        zoneClass: "zone-warm",
        color: "#f59e0b",
        headline: "合理偏高",
        desc: `當前本益比為 ${cur}x，高於近 ${years} 年平均本益比 ${avg}x（+${z.toFixed(1)}SD），反映市場給予成長溢價。`,
      };
    }
    return {
      zoneClass: "zone-hot",
      color: "#ef4444",
      headline: "評價過熱",
      desc: `當前本益比達 ${cur}x，超出近 ${years} 年平均 ${avg}x 逾 +${z.toFixed(1)}SD，位處歷史極樂觀區間，宜留意追高風險。`,
    };
  }

  function renderSidebarsAndAnalyst() {
    const d = mState.data;
    if (!d) return;

    const pts = sliceAndResampleSeries(d.valuation_series, mState.valYears, mState.valFreq);
    const stats = computePeStats(pts, d.quote);
    const vStatus = classifyValuationStatus(stats, mState.valYears, d.quote);

    dom.valRangeLabel.textContent = `近 ${mState.valYears} 年`;
    dom.valCard.className = `sm-side-card val-status-card ${vStatus.zoneClass}`;
    dom.valHeadline.textContent = vStatus.headline;
    dom.valHeadline.style.color = vStatus.color;
    dom.valDesc.textContent = vStatus.desc;

    dom.valKvList.innerHTML = `
      <div class="sm-kv-row"><span>現在本益比 (PE)</span><strong>${stats.curPe ? `${stats.curPe.toFixed(2)}x` : "--"}</strong></div>
      <div class="sm-kv-row"><span>近${mState.valYears}年平均本益比</span><strong>${stats.valid ? `${stats.mean.toFixed(2)}x` : "--"}</strong></div>
      <div class="sm-kv-row"><span>預估本益比 (Forward)</span><strong>${d.quote.forward_pe ? `${d.quote.forward_pe.toFixed(2)}x` : "--"}</strong></div>
      <div class="sm-kv-row"><span>過去高低區間</span><strong>${stats.valid ? `${stats.minPe.toFixed(1)}x ~ ${stats.maxPe.toFixed(1)}x` : "--"}</strong></div>
      <div class="sm-kv-row"><span>歷史本益比位階</span><strong>${stats.zScore !== null ? `${fmtSigned(stats.zScore, 2, " SD")} (PR${stats.percentile})` : "--"}</strong></div>
    `;

    const q = d.quality || {};
    dom.marketTag.textContent = d.market === "TPEX" ? "上櫃" : "上市";
    const roe = q.roe_pct;
    const opm = q.op_margin;
    const debt = q.debt_ratio_pct;

    let qTitle = "穩健經營";
    let qColor = "#38bdf8";
    let qDesc = "獲利結構與財務槓桿維持常態水準，建議搭配季度毛利率與營收年增率追蹤。";
    if (roe !== null && roe >= 15 && (debt === null || debt < 60)) {
      qTitle = "高品質獲利";
      qColor = "#22c55e";
      qDesc = "ROE 表現優異且負債槓桿未達警戒，獲利具備實質本業支撐。";
    } else if (roe !== null && roe >= 10) {
      qTitle = "獲利體質良好";
      qColor = "#10b981";
      qDesc = "股東權益報酬率維持雙位數水準，整體營運效率穩健。";
    } else if ((roe !== null && roe < 0) || (opm !== null && opm < 0)) {
      qTitle = "獲利調整期";
      qColor = "#f59e0b";
      qDesc = "近期本業或稅後獲利處於逆風調整階段，宜觀察單月營收與毛利率何時轉正。";
    }

    dom.qualHeadline.textContent = qTitle;
    dom.qualHeadline.style.color = qColor;
    dom.qualDesc.textContent = qDesc;
    dom.qualKvList.innerHTML = `
      <div class="sm-kv-row"><span>ROE (股東權益報酬率)</span><strong>${fmtNum(roe, 1, "%")}</strong></div>
      <div class="sm-kv-row"><span>營業毛利率</span><strong>${fmtNum(q.gross_margin, 1, "%")}</strong></div>
      <div class="sm-kv-row"><span>營業利益率</span><strong>${fmtNum(opm, 1, "%")}</strong></div>
      <div class="sm-kv-row"><span>負債比 (估算)</span><strong>${fmtNum(debt, 1, "%")}</strong></div>
      <div class="sm-kv-row"><span>股價淨值比 (P/B)</span><strong>${fmtNum(q.pbr, 2, "x")}</strong></div>
      <div class="sm-kv-row"><span>現金殖利率</span><strong>${fmtNum(q.dividend_yield, 2, "%")}</strong></div>
    `;

    const qt = d.quote;
    const inst = d.institutional || [];
    const last5 = inst.slice(-5);
    const sum5Tot = last5.reduce((s, r) => s + (r.tot || 0), 0);
    const sum5F = last5.reduce((s, r) => s + (r.f || 0), 0);
    const sum5T = last5.reduce((s, r) => s + (r.t || 0), 0);

    let pct52 = 50;
    if (qt.price && qt.high_52w && qt.low_52w && qt.high_52w > qt.low_52w) {
      pct52 = Math.max(0, Math.min(100, ((qt.price - qt.low_52w) / (qt.high_52w - qt.low_52w)) * 100));
    }

    dom.quoteKvList.innerHTML = `
      <div class="sm-kv-row"><span>當前收盤價</span><strong>${fmtNum(qt.price, 2, " 元")}</strong></div>
      <div class="sm-kv-row"><span>當日漲跌</span><strong class="${vCls(qt.change)}">${fmtSigned(qt.change, 2)} (${fmtSigned(qt.change_pct, 2, "%")})</strong></div>
      <div class="sm-kv-row"><span>近四季累計 EPS</span><strong>${fmtNum(qt.ttm_eps, 2, " 元")}</strong></div>
      <div class="sm-kv-row"><span>總市值</span><strong>${qt.market_cap_yi ? `${qt.market_cap_yi.toLocaleString()} 億` : "--"}</strong></div>
      <div>
        <div class="sm-kv-row"><span>52週高低 (${fmtNum(qt.low_52w, 1)} ~ ${fmtNum(qt.high_52w, 1)})</span><strong>${Math.round(pct52)}%</strong></div>
        <div class="range-52w-bar"><div class="range-52w-dot" style="left:${pct52}%"></div></div>
      </div>
      <div class="sm-kv-row"><span>近5日三大法人</span><strong class="${vCls(sum5Tot)}">${fmtSigned(sum5Tot, 2, " 億")}</strong></div>
      <div class="sm-kv-row"><span>外資 / 投信近5日</span><span><b class="${vCls(sum5F)}">${fmtSigned(sum5F, 2)}</b> / <b class="${vCls(sum5T)}">${fmtSigned(sum5T, 2)} 億</b></span></div>
    `;

    const parts = [];
    if (stats.valid && stats.curPe) {
      parts.push(
        `【估值位階】${d.name}(${d.code}) 目前本益比 ${stats.curPe.toFixed(1)}x，對比近 ${mState.valYears} 年歷史平均本益比 ${stats.mean.toFixed(1)}x 處於「${vStatus.headline}」區間（歷史百分位 PR${stats.percentile}）。`
      );
    } else if (qt.pbr) {
      parts.push(`【估值位階】${d.name}(${d.code}) 目前股價淨值比為 ${qt.pbr.toFixed(2)}x，殖利率 ${fmtNum(qt.dividend_yield, 2, "%")}。`);
    }

    const lastM = d.monthly_revenue?.[d.monthly_revenue.length - 1];
    const lastQ = d.quarterly?.[d.quarterly.length - 1];
    if (lastM || lastQ) {
      const mTxt = lastM
        ? `${lastM.ym} 單月營收 ${lastM.revenue_yi} 億元（年增 YoY ${fmtSigned(lastM.yoy_pct, 1, "%")}）`
        : "";
      const qTxt = lastQ && lastQ.eps !== null
        ? `${lastQ.quarter} 單季 EPS ${lastQ.eps.toFixed(2)} 元${lastQ.ttm_eps ? `（近四季 TTM EPS ${lastQ.ttm_eps.toFixed(2)} 元）` : ""}`
        : "";
      parts.push(`【基本面動能】${[mTxt, qTxt].filter(Boolean).join("；")}。`);
    }

    const chipAction =
      sum5F > 0.02 && sum5T > 0.02
        ? "外資與投信同步站在買方（土洋同買）"
        : sum5T > 0.02 && sum5F <= 0.02
          ? "投信持續買超認養、外資相對調節（土洋對作）"
          : sum5F > 0.02 && sum5T <= 0.02
            ? "外資偏多買進、投信觀望或調節"
            : sum5Tot < -0.05
              ? "三大法人近 5 日偏向調節賣超"
              : "三大法人近 5 日買賣力道相對中性";
    parts.push(`【籌碼態度】近 5 日三大法人合計 ${fmtSigned(sum5Tot, 2, " 億元")}，呈現${chipAction}。`);

    dom.analystText.textContent = parts.join(" ");
  }

  // TAB 1: PE River & Historical PE
  function drawValuationChart() {
    const d = mState.data;
    if (!d || mState.activeTab !== "valuation") return;

    const pts = sliceAndResampleSeries(d.valuation_series, mState.valYears, mState.valFreq);
    const stats = computePeStats(pts, d.quote);

    if (mState.valType === "river") {
      dom.valLegend.innerHTML = [
        `<span class="sm-leg-item"><i class="sm-leg-swatch" style="background:var(--text-primary);height:3px"></i>股價 Price</span>`,
        ...BAND_DEFS.map(
          (b) =>
            `<span class="sm-leg-item"><i class="sm-leg-swatch" style="background:${b.color};border-top:1px dashed ${b.color}"></i>${b.label}${stats.valid ? ` ${stats.bandMultiples[b.key].toFixed(1)}x` : ""}</span>`
        ),
      ].join("");
    } else {
      dom.valLegend.innerHTML = [
        `<span class="sm-leg-item"><i class="sm-leg-swatch" style="background:#38bdf8;height:3px"></i>歷史本益比 (PE)</span>`,
        `<span class="sm-leg-item"><i class="sm-leg-swatch" style="background:#eab308"></i>近${mState.valYears}年平均本益比 (${stats.valid ? `${stats.mean.toFixed(1)}x` : "--"})</span>`,
        `<span class="sm-leg-item"><i class="sm-leg-swatch" style="background:#ef4444"></i>+1SD / +2SD</span>`,
        `<span class="sm-leg-item"><i class="sm-leg-swatch" style="background:#22c55e"></i>-1SD / -2SD</span>`,
      ].join("");
    }

    const latestEps = d.quote.ttm_eps || pts[pts.length - 1]?.eps;
    if (stats.valid && latestEps && latestEps > 0) {
      dom.peBandsGrid.innerHTML = [...BAND_DEFS]
        .reverse()
        .map((b, idx, arr) => {
          const mult = stats.bandMultiples[b.key];
          const targetP = mult * latestEps;
          const nextMult = idx < arr.length - 1 ? stats.bandMultiples[arr[idx + 1].key] : Infinity;
          const prevMult = idx > 0 ? stats.bandMultiples[arr[idx - 1].key] : 0;
          const curPe = stats.curPe || 0;
          const isHere =
            (idx === 0 && curPe <= (mult + nextMult) / 2) ||
            (idx === arr.length - 1 && curPe > (prevMult + mult) / 2) ||
            (idx > 0 && idx < arr.length - 1 && curPe > (prevMult + mult) / 2 && curPe <= (mult + nextMult) / 2);

          return `
            <div class="sm-band-box ${isHere ? "current-zone" : ""}">
              <div style="color:${b.color};font-weight:700">${b.label}</div>
              <div style="font-size:1.02rem;font-weight:800;margin-top:2px">${targetP.toFixed(1)} 元</div>
              <div style="color:var(--text-secondary);font-size:0.73rem">PE ${mult.toFixed(1)}x ${isHere ? "｜★ 目前區間" : ""}</div>
            </div>
          `;
        })
        .join("");
    } else {
      dom.peBandsGrid.innerHTML = "";
    }

    const canvas = dom.valCanvas;
    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(280, Math.floor(rect.width));
    const height = Math.max(220, Math.floor(rect.height));
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);

    const ctx = canvas.getContext("2d");
    ctx.save();
    ctx.scale(dpr, dpr);

    ctx.fillStyle = cssVar("--canvas-bg");
    ctx.fillRect(0, 0, width, height);

    if (pts.length < 2) {
      ctx.fillStyle = cssVar("--text-secondary");
      ctx.font = "13px -apple-system, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("歷史估值資料點不足", width / 2, height / 2);
      ctx.restore();
      return;
    }

    const pad = { left: 54, right: 20, top: 18, bottom: 30 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    let minY = Infinity;
    let maxY = -Infinity;

    if (mState.valType === "river") {
      for (const p of pts) {
        if (p.c) {
          minY = Math.min(minY, p.c);
          maxY = Math.max(maxY, p.c);
        }
        if (stats.valid && p.eps && p.eps > 0) {
          minY = Math.min(minY, p.eps * stats.bandMultiples.m2);
          maxY = Math.max(maxY, p.eps * stats.bandMultiples.p2);
        }
      }
    } else {
      for (const p of pts) {
        if (p.pe && p.pe > 0 && p.pe < 220) {
          minY = Math.min(minY, p.pe);
          maxY = Math.max(maxY, p.pe);
        }
      }
      if (stats.valid) {
        minY = Math.min(minY, stats.bandMultiples.m2);
        maxY = Math.max(maxY, stats.bandMultiples.p2);
      }
    }

    if (!Number.isFinite(minY) || !Number.isFinite(maxY)) {
      minY = 0;
      maxY = 100;
    }
    const spanY = Math.max(1, maxY - minY);
    minY = Math.max(0, minY - spanY * 0.08);
    maxY = maxY + spanY * 0.08;

    const toX = (i) => pad.left + (i / (pts.length - 1)) * plotW;
    const toY = (v) => pad.top + (1 - (v - minY) / (maxY - minY)) * plotH;

    ctx.strokeStyle = cssVar("--canvas-grid");
    ctx.fillStyle = cssVar("--canvas-text");
    ctx.font = "11px -apple-system, sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (let g = 0; g <= 4; g++) {
      const val = minY + ((maxY - minY) * g) / 4;
      const py = toY(val);
      ctx.beginPath();
      ctx.moveTo(pad.left, py);
      ctx.lineTo(pad.left + plotW, py);
      ctx.stroke();
      ctx.globalAlpha = 0.75;
      ctx.fillText(mState.valType === "river" ? val.toFixed(0) : `${val.toFixed(1)}x`, pad.left - 7, py);
      ctx.globalAlpha = 1;
    }

    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    const xTickCount = width < 520 ? 4 : 6;
    for (let t = 0; t < xTickCount; t++) {
      const idx = Math.round((t / (xTickCount - 1)) * (pts.length - 1));
      const px = toX(idx);
      ctx.globalAlpha = 0.75;
      ctx.fillText(pts[idx].d.slice(0, 7), px, pad.top + plotH + 7);
      ctx.globalAlpha = 1;
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.left, pad.top, plotW, plotH);
    ctx.clip();

    if (mState.valType === "river") {
      if (stats.valid) {
        const zonePairs = [
          ["p2", "p1", "rgba(239,68,68,0.08)"],
          ["p1", "mean", "rgba(245,158,11,0.08)"],
          ["mean", "m1", "rgba(34,197,94,0.08)"],
          ["m1", "m2", "rgba(16,185,129,0.10)"],
        ];
        for (const [hiK, loK, fillCol] of zonePairs) {
          ctx.fillStyle = fillCol;
          ctx.beginPath();
          let started = false;
          const validIndices = [];
          for (let i = 0; i < pts.length; i++) {
            if (pts[i].eps && pts[i].eps > 0) {
              validIndices.push(i);
              const px = toX(i);
              const py = toY(pts[i].eps * stats.bandMultiples[hiK]);
              if (!started) {
                ctx.moveTo(px, py);
                started = true;
              } else {
                ctx.lineTo(px, py);
              }
            }
          }
          for (let k = validIndices.length - 1; k >= 0; k--) {
            const i = validIndices[k];
            ctx.lineTo(toX(i), toY(pts[i].eps * stats.bandMultiples[loK]));
          }
          if (started) {
            ctx.closePath();
            ctx.fill();
          }
        }

        for (const b of BAND_DEFS) {
          const mult = stats.bandMultiples[b.key];
          ctx.strokeStyle = b.color;
          ctx.lineWidth = b.key === "mean" ? 1.8 : 1.3;
          ctx.setLineDash(b.key === "mean" ? [] : [5, 4]);
          ctx.beginPath();
          let penDown = false;
          for (let i = 0; i < pts.length; i++) {
            const eps = pts[i].eps;
            if (eps && eps > 0) {
              const px = toX(i);
              const py = toY(eps * mult);
              if (!penDown) {
                ctx.moveTo(px, py);
                penDown = true;
              } else {
                ctx.lineTo(px, py);
              }
            } else {
              penDown = false;
            }
          }
          ctx.stroke();
        }
        ctx.setLineDash([]);
      }

      ctx.strokeStyle = cssVar("--text-primary");
      ctx.lineWidth = 2.3;
      ctx.beginPath();
      pts.forEach((p, i) => {
        const px = toX(i);
        const py = toY(p.c);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    } else {
      if (stats.valid) {
        for (const b of BAND_DEFS) {
          const mult = stats.bandMultiples[b.key];
          const py = toY(mult);
          ctx.strokeStyle = b.key === "mean" ? "#eab308" : b.color;
          ctx.lineWidth = b.key === "mean" ? 2.0 : 1.2;
          ctx.setLineDash(b.key === "mean" ? [] : [5, 4]);
          ctx.beginPath();
          ctx.moveTo(pad.left, py);
          ctx.lineTo(pad.left + plotW, py);
          ctx.stroke();
        }
        ctx.setLineDash([]);
      }

      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 2.3;
      ctx.beginPath();
      let pen = false;
      pts.forEach((p, i) => {
        if (p.pe && p.pe > 0 && p.pe < 220) {
          const px = toX(i);
          const py = toY(p.pe);
          if (!pen) {
            ctx.moveTo(px, py);
            pen = true;
          } else {
            ctx.lineTo(px, py);
          }
        } else {
          pen = false;
        }
      });
      ctx.stroke();
    }

    ctx.restore();
    ctx.restore();

    mState.valPlotPoints = pts;
    mState.valPlotGeom = { pad, plotW, plotH, stats };
  }

  // =========================================================
  // TAB 2 (Technical K-Line 1Y/3Y/5Y + Intraday + Chips)
  // =========================================================
  function resampleOhlcv(raw5y, freq) {
    // raw5y item: [date, open, high, low, close, vol_lots]
    if (!raw5y || raw5y.length === 0) return [];
    const bars = raw5y.map((r) => ({
      d: r[0],
      o: r[1],
      h: r[2],
      l: r[3],
      c: r[4],
      v: r[5] || 0,
    }));
    if (freq === "D") return bars;

    const grouped = new Map();
    for (const b of bars) {
      const key = freq === "W" ? getIsoWeekKey(b.d) : b.d.slice(0, 7);
      if (!grouped.has(key)) {
        grouped.set(key, { ...b });
      } else {
        const g = grouped.get(key);
        g.d = b.d;
        g.h = Math.max(g.h, b.h);
        g.l = Math.min(g.l, b.l);
        g.c = b.c;
        g.v += b.v;
      }
    }
    return Array.from(grouped.values());
  }

  function attachTechnicalIndicators(bars, freq) {
    const n = bars.length;
    const maPeriods = freq === "M" ? [5, 12, 36] : freq === "W" ? [5, 20, 60] : [5, 20, 60, 120];

    for (const p of maPeriods) {
      let sum = 0;
      for (let i = 0; i < n; i++) {
        sum += bars[i].c;
        if (i >= p) sum -= bars[i - p].c;
        bars[i][`ma${p}`] = i >= p - 1 ? sum / p : null;
      }
    }

    // Volume MA5 & MA20
    let vSum5 = 0;
    let vSum20 = 0;
    for (let i = 0; i < n; i++) {
      vSum5 += bars[i].v;
      vSum20 += bars[i].v;
      if (i >= 5) vSum5 -= bars[i - 5].v;
      if (i >= 20) vSum20 -= bars[i - 20].v;
      bars[i].vma5 = i >= 4 ? vSum5 / 5 : null;
      bars[i].vma20 = i >= 19 ? vSum20 / 20 : null;
    }

    // KD (9, 3, 3)
    let kVal = 50;
    let dVal = 50;
    for (let i = 0; i < n; i++) {
      const start = Math.max(0, i - 8);
      let hi9 = -Infinity;
      let lo9 = Infinity;
      for (let j = start; j <= i; j++) {
        if (bars[j].h > hi9) hi9 = bars[j].h;
        if (bars[j].l < lo9) lo9 = bars[j].l;
      }
      const rsv = hi9 > lo9 ? ((bars[i].c - lo9) / (hi9 - lo9)) * 100 : 50;
      kVal = (2 / 3) * kVal + (1 / 3) * rsv;
      dVal = (2 / 3) * dVal + (1 / 3) * kVal;
      bars[i].k9 = kVal;
      bars[i].d9 = dVal;
    }

    // MACD (12, 26, 9)
    let ema12 = bars[0]?.c || 0;
    let ema26 = bars[0]?.c || 0;
    let dea = 0;
    for (let i = 0; i < n; i++) {
      const c = bars[i].c;
      ema12 = i === 0 ? c : (2 / 13) * c + (11 / 13) * ema12;
      ema26 = i === 0 ? c : (2 / 27) * c + (25 / 27) * ema26;
      const dif = ema12 - ema26;
      dea = i === 0 ? dif : (2 / 10) * dif + (8 / 10) * dea;
      bars[i].dif = dif;
      bars[i].dea = dea;
      bars[i].osc = dif - dea;
    }

    // RSI (6, 12)
    let avgGain6 = 0,
      avgLoss6 = 0,
      avgGain12 = 0,
      avgLoss12 = 0;
    for (let i = 0; i < n; i++) {
      if (i === 0) {
        bars[i].rsi6 = 50;
        bars[i].rsi12 = 50;
        continue;
      }
      const diff = bars[i].c - bars[i - 1].c;
      const gain = diff > 0 ? diff : 0;
      const loss = diff < 0 ? -diff : 0;
      avgGain6 = (avgGain6 * 5 + gain) / 6;
      avgLoss6 = (avgLoss6 * 5 + loss) / 6;
      avgGain12 = (avgGain12 * 11 + gain) / 12;
      avgLoss12 = (avgLoss12 * 11 + loss) / 12;
      bars[i].rsi6 = avgLoss6 === 0 ? 100 : 100 - 100 / (1 + avgGain6 / avgLoss6);
      bars[i].rsi12 = avgLoss12 === 0 ? 100 : 100 - 100 / (1 + avgGain12 / avgLoss12);
    }

    return maPeriods;
  }

  function updateKlineReadout(bar, prevBar, maPeriods) {
    if (!bar) {
      dom.techReadout.textContent = "--";
      return;
    }
    const prevC = prevBar ? prevBar.c : bar.o;
    const chg = bar.c - prevC;
    const chgPct = prevC > 0 ? (chg / prevC) * 100 : 0;
    const maColors = ["#f59e0b", "#38bdf8", "#a855f7", "#ec4899"];
    const maHtml = maPeriods
      .map((p, idx) => {
        const val = bar[`ma${p}`];
        return val
          ? `<span style="color:${maColors[idx % maColors.length]};font-weight:700">MA${p} ${val.toFixed(2)}</span>`
          : "";
      })
      .filter(Boolean)
      .join(" ");

    let subHtml = "";
    if (mState.subInd === "kd") {
      subHtml = `｜ <span style="color:#f59e0b">K9 ${bar.k9.toFixed(1)}</span> <span style="color:#a855f7">D9 ${bar.d9.toFixed(1)}</span>`;
    } else if (mState.subInd === "macd") {
      subHtml = `｜ <span style="color:#38bdf8">DIF ${bar.dif.toFixed(2)}</span> <span style="color:#f59e0b">MACD ${bar.dea.toFixed(2)}</span> <span class="${vCls(bar.osc)}">OSC ${bar.osc.toFixed(2)}</span>`;
    } else if (mState.subInd === "rsi") {
      subHtml = `｜ <span style="color:#f59e0b">RSI6 ${bar.rsi6.toFixed(1)}</span> <span style="color:#38bdf8">RSI12 ${bar.rsi12.toFixed(1)}</span>`;
    }

    dom.techReadout.innerHTML = `
      <strong>${bar.d}</strong>
      <span>開 <b>${bar.o.toFixed(2)}</b></span>
      <span>高 <b class="val-pos">${bar.h.toFixed(2)}</b></span>
      <span>低 <b class="val-neg">${bar.l.toFixed(2)}</b></span>
      <span>收 <b class="${vCls(chg)}">${bar.c.toFixed(2)} (${fmtSigned(chgPct, 2, "%")})</b></span>
      <span>量 <b>${bar.v.toLocaleString()} 張</b></span>
      ${maHtml}
      ${subHtml}
    `;
  }

  function drawKlineTechnicalChart() {
    const d = mState.data;
    const canvas = dom.chipsCanvas;
    if (!d || !canvas) return;

    const allBars = resampleOhlcv(d.ohlcv_5y || [], mState.kFreq);
    const maPeriods = attachTechnicalIndicators(allBars, mState.kFreq);

    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(280, Math.floor(rect.width));
    const height = Math.max(260, Math.floor(rect.height));
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);

    const ctx = canvas.getContext("2d");
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = cssVar("--canvas-bg");
    ctx.fillRect(0, 0, width, height);

    if (allBars.length < 3) {
      ctx.fillStyle = cssVar("--text-secondary");
      ctx.font = "13px -apple-system, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("歷史 K 線資料不足", width / 2, height / 2);
      ctx.restore();
      return;
    }

    // Slice by selected range (0.25Y / 0.5Y / 1Y / 3Y / 5Y)
    const lastD = allBars[allBars.length - 1].d;
    const [ly, lm, ld] = lastD.split("-").map(Number);
    const daysBack = Math.round(mState.kRangeYears * 365.25);
    const cutoffDt = new Date(ly, lm - 1, ld - daysBack);
    const cutoffStr = cutoffDt.toISOString().slice(0, 10);
    let startIdx = allBars.findIndex((b) => b.d >= cutoffStr);
    if (startIdx < 0) startIdx = 0;
    const viewBars = allBars.slice(startIdx);

    const pad = { left: 52, right: 16, top: 14, bottom: 26 };
    const plotW = width - pad.left - pad.right;
    const mainH = Math.floor((height - pad.top - pad.bottom) * 0.67);
    const gapH = 14;
    const subTop = pad.top + mainH + gapH;
    const subH = height - pad.bottom - subTop;

    // Price range across candlesticks & MAs
    let minP = Infinity;
    let maxP = -Infinity;
    for (const b of viewBars) {
      if (b.l < minP) minP = b.l;
      if (b.h > maxP) maxP = b.h;
      for (const p of maPeriods) {
        const mv = b[`ma${p}`];
        if (mv) {
          if (mv < minP) minP = mv;
          if (mv > maxP) maxP = mv;
        }
      }
    }
    const pSpan = Math.max(0.5, maxP - minP);
    minP = Math.max(0, minP - pSpan * 0.06);
    maxP = maxP + pSpan * 0.06;

    const toYP = (v) => pad.top + (1 - (v - minP) / (maxP - minP)) * mainH;
    const stepX = plotW / viewBars.length;
    const candleW = Math.max(1.2, Math.min(16, stepX * 0.72));

    // Main Grid
    ctx.strokeStyle = cssVar("--canvas-grid");
    ctx.fillStyle = cssVar("--canvas-text");
    ctx.font = "10.5px -apple-system, sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (let g = 0; g <= 4; g++) {
      const pv = minP + ((maxP - minP) * g) / 4;
      const py = toYP(pv);
      ctx.beginPath();
      ctx.moveTo(pad.left, py);
      ctx.lineTo(pad.left + plotW, py);
      ctx.stroke();
      ctx.globalAlpha = 0.75;
      ctx.fillText(pv >= 100 ? pv.toFixed(0) : pv.toFixed(1), pad.left - 6, py);
      ctx.globalAlpha = 1;
    }

    ctx.strokeRect(pad.left, pad.top, plotW, mainH);
    ctx.strokeRect(pad.left, subTop, plotW, subH);

    // Candlesticks
    const upCol = "#ef4444";
    const dnCol = "#22c55e";
    for (let i = 0; i < viewBars.length; i++) {
      const b = viewBars[i];
      const prevB = startIdx + i > 0 ? allBars[startIdx + i - 1] : null;
      const isUp = b.c > b.o || (b.c === b.o && (!prevB || b.c >= prevB.c));
      const col = isUp ? upCol : dnCol;
      const cx = pad.left + stepX * (i + 0.5);

      ctx.strokeStyle = col;
      ctx.fillStyle = col;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(cx, toYP(b.h));
      ctx.lineTo(cx, toYP(b.l));
      ctx.stroke();

      const yOpen = toYP(b.o);
      const yClose = toYP(b.c);
      const bodyTop = Math.min(yOpen, yClose);
      const bodyH = Math.max(1.4, Math.abs(yClose - yOpen));
      ctx.fillRect(cx - candleW / 2, bodyTop, candleW, bodyH);
    }

    // Moving Average Lines
    const maColors = ["#f59e0b", "#38bdf8", "#a855f7", "#ec4899"];
    maPeriods.forEach((p, mIdx) => {
      ctx.strokeStyle = maColors[mIdx % maColors.length];
      ctx.lineWidth = 1.45;
      ctx.beginPath();
      let pen = false;
      for (let i = 0; i < viewBars.length; i++) {
        const mv = viewBars[i][`ma${p}`];
        if (mv) {
          const cx = pad.left + stepX * (i + 0.5);
          const py = toYP(mv);
          if (!pen) {
            ctx.moveTo(cx, py);
            pen = true;
          } else {
            ctx.lineTo(cx, py);
          }
        }
      }
      ctx.stroke();
    });

    // Sub-Indicator Panel
    if (mState.subInd === "vol") {
      const maxV = Math.max(10, ...viewBars.map((b) => b.v)) * 1.12;
      const toYV = (v) => subTop + (1 - v / maxV) * subH;

      ctx.fillStyle = cssVar("--canvas-text");
      ctx.globalAlpha = 0.72;
      ctx.textAlign = "right";
      ctx.fillText(
        maxV >= 10000 ? `${(maxV / 1000).toFixed(0)}k張` : `${Math.round(maxV)}張`,
        pad.left - 6,
        subTop + 8
      );
      ctx.globalAlpha = 1;

      for (let i = 0; i < viewBars.length; i++) {
        const b = viewBars[i];
        const prevB = startIdx + i > 0 ? allBars[startIdx + i - 1] : null;
        const isUp = b.c > b.o || (b.c === b.o && (!prevB || b.c >= prevB.c));
        const cx = pad.left + stepX * (i + 0.5);
        const py = toYV(b.v);
        ctx.fillStyle = isUp ? "rgba(239,68,68,0.72)" : "rgba(34,197,94,0.72)";
        ctx.fillRect(cx - candleW / 2, py, candleW, Math.max(1, subTop + subH - py));
      }

      // Volume MA5
      ctx.strokeStyle = "#f59e0b";
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      let pen = false;
      viewBars.forEach((b, i) => {
        if (b.vma5 !== null) {
          const cx = pad.left + stepX * (i + 0.5);
          const py = toYV(b.vma5);
          if (!pen) {
            ctx.moveTo(cx, py);
            pen = true;
          } else ctx.lineTo(cx, py);
        }
      });
      ctx.stroke();
    } else if (mState.subInd === "kd" || mState.subInd === "rsi") {
      const toY100 = (v) => subTop + (1 - Math.max(0, Math.min(100, v)) / 100) * subH;
      const hiRef = mState.subInd === "kd" ? 80 : 70;
      const loRef = mState.subInd === "kd" ? 20 : 30;

      ctx.strokeStyle = cssVar("--canvas-grid");
      ctx.setLineDash([4, 4]);
      for (const ref of [hiRef, 50, loRef]) {
        const py = toY100(ref);
        ctx.beginPath();
        ctx.moveTo(pad.left, py);
        ctx.lineTo(pad.left + plotW, py);
        ctx.stroke();
        ctx.fillStyle = cssVar("--canvas-text");
        ctx.globalAlpha = 0.7;
        ctx.textAlign = "right";
        ctx.fillText(String(ref), pad.left - 6, py);
        ctx.globalAlpha = 1;
      }
      ctx.setLineDash([]);

      const k1 = mState.subInd === "kd" ? "k9" : "rsi6";
      const k2 = mState.subInd === "kd" ? "d9" : "rsi12";
      const c1 = "#f59e0b";
      const c2 = mState.subInd === "kd" ? "#a855f7" : "#38bdf8";

      for (const [key, col] of [
        [k1, c1],
        [k2, c2],
      ]) {
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        viewBars.forEach((b, i) => {
          const cx = pad.left + stepX * (i + 0.5);
          const py = toY100(b[key]);
          if (i === 0) ctx.moveTo(cx, py);
          else ctx.lineTo(cx, py);
        });
        ctx.stroke();
      }
    } else if (mState.subInd === "macd") {
      let maxM = 0.1;
      for (const b of viewBars) {
        maxM = Math.max(maxM, Math.abs(b.dif), Math.abs(b.dea), Math.abs(b.osc));
      }
      maxM *= 1.15;
      const zeroM = subTop + subH / 2;
      const toYM = (v) => zeroM - (v / maxM) * (subH / 2);

      ctx.strokeStyle = cssVar("--canvas-axis");
      ctx.beginPath();
      ctx.moveTo(pad.left, zeroM);
      ctx.lineTo(pad.left + plotW, zeroM);
      ctx.stroke();

      viewBars.forEach((b, i) => {
        const cx = pad.left + stepX * (i + 0.5);
        const py = toYM(b.osc);
        ctx.fillStyle = b.osc >= 0 ? "rgba(239,68,68,0.75)" : "rgba(34,197,94,0.75)";
        ctx.fillRect(cx - candleW / 2, Math.min(zeroM, py), candleW, Math.max(1, Math.abs(zeroM - py)));
      });

      for (const [key, col] of [
        ["dif", "#38bdf8"],
        ["dea", "#f59e0b"],
      ]) {
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.45;
        ctx.beginPath();
        viewBars.forEach((b, i) => {
          const cx = pad.left + stepX * (i + 0.5);
          const py = toYM(b[key]);
          if (i === 0) ctx.moveTo(cx, py);
          else ctx.lineTo(cx, py);
        });
        ctx.stroke();
      }
    }

    // X-Axis Date Labels
    ctx.fillStyle = cssVar("--canvas-text");
    ctx.globalAlpha = 0.75;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    const xTicks = width < 520 ? 4 : 6;
    for (let t = 0; t < xTicks; t++) {
      const idx = Math.round((t / (xTicks - 1)) * (viewBars.length - 1));
      const cx = pad.left + stepX * (idx + 0.5);
      const lbl = mState.kRangeYears >= 3 ? viewBars[idx].d.slice(0, 7) : viewBars[idx].d.slice(2);
      ctx.fillText(lbl, cx, subTop + subH + 6);
    }
    ctx.globalAlpha = 1;

    // Crosshair Overlay if hovered
    const hIdx =
      mState.techHoverIdx !== null && mState.techHoverIdx >= 0 && mState.techHoverIdx < viewBars.length
        ? mState.techHoverIdx
        : viewBars.length - 1;

    if (mState.techHoverIdx !== null && hIdx < viewBars.length) {
      const hBar = viewBars[hIdx];
      const hCx = pad.left + stepX * (hIdx + 0.5);
      const hPy = toYP(hBar.c);
      ctx.strokeStyle = "rgba(148, 163, 184, 0.55)";
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(hCx, pad.top);
      ctx.lineTo(hCx, subTop + subH);
      ctx.moveTo(pad.left, hPy);
      ctx.lineTo(pad.left + plotW, hPy);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.restore();

    const dispBar = viewBars[hIdx];
    const dispPrev = startIdx + hIdx > 0 ? allBars[startIdx + hIdx - 1] : null;
    updateKlineReadout(dispBar, dispPrev, maPeriods);

    mState.techRenderCache = { mode: "kline", pad, plotW, count: viewBars.length };
  }

  // Draw Intraday 1-Minute Chart (09:00 ~ 13:30)
  function drawIntradayChart() {
    const d = mState.data;
    const canvas = dom.chipsCanvas;
    if (!d || !canvas) return;

    const intra = d.intraday || {};
    const bars = intra.bars || []; // [ ["09:00", price, vwap, vol_lots], ... ]

    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(280, Math.floor(rect.width));
    const height = Math.max(260, Math.floor(rect.height));
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);

    const ctx = canvas.getContext("2d");
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = cssVar("--canvas-bg");
    ctx.fillRect(0, 0, width, height);

    if (bars.length < 2) {
      dom.techReadout.textContent = "目前暫無當日分時走勢資料";
      ctx.fillStyle = cssVar("--text-secondary");
      ctx.font = "13px -apple-system, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("目前暫無當日 1 分鐘分時走勢資料", width / 2, height / 2);
      ctx.restore();
      return;
    }

    const prevClose = intra.prev_close || bars[0][1];
    const pad = { left: 54, right: 54, top: 18, bottom: 26 };
    const plotW = width - pad.left - pad.right;
    const mainH = Math.floor((height - pad.top - pad.bottom) * 0.7);
    const subTop = pad.top + mainH + 12;
    const subH = height - pad.bottom - subTop;

    // Symmetric price bounds around prevClose (Taiwan intraday chart style!)
    let maxDiff = Math.max(prevClose * 0.012, 0.2);
    let hiPrice = -Infinity;
    let loPrice = Infinity;
    let hiIdx = 0;
    let loIdx = 0;
    bars.forEach((b, idx) => {
      const p = b[1];
      maxDiff = Math.max(maxDiff, Math.abs(p - prevClose));
      if (p > hiPrice) {
        hiPrice = p;
        hiIdx = idx;
      }
      if (p < loPrice) {
        loPrice = p;
        loIdx = idx;
      }
    });
    maxDiff *= 1.15;
    const minP = prevClose - maxDiff;
    const maxP = prevClose + maxDiff;

    // Map "HH:MM" to 0..270 minutes from 09:00 to 13:30
    const timeToMin = (tStr) => {
      const [hh, mm] = tStr.split(":").map(Number);
      return Math.max(0, Math.min(270, (hh - 9) * 60 + mm));
    };
    const toX = (tStr) => pad.left + (timeToMin(tStr) / 270) * plotW;
    const toYP = (p) => pad.top + (1 - (p - minP) / (maxP - minP)) * mainH;

    // Grid & PrevClose Reference Line
    ctx.strokeStyle = cssVar("--canvas-grid");
    ctx.font = "10.5px -apple-system, sans-serif";
    for (let g = 0; g <= 4; g++) {
      const pv = maxP - ((maxP - minP) * g) / 4;
      const pct = ((pv - prevClose) / prevClose) * 100;
      const py = toYP(pv);

      if (g === 2) {
        ctx.save();
        ctx.strokeStyle = cssVar("--canvas-axis");
        ctx.lineWidth = 1.4;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(pad.left, py);
        ctx.lineTo(pad.left + plotW, py);
        ctx.stroke();
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.moveTo(pad.left, py);
        ctx.lineTo(pad.left + plotW, py);
        ctx.stroke();
      }

      ctx.fillStyle = g < 2 ? "#f87171" : g > 2 ? "#34d399" : cssVar("--canvas-text");
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(pv.toFixed(2), pad.left - 6, py);
      ctx.textAlign = "left";
      ctx.fillText(`${pct > 0 ? "+" : ""}${pct.toFixed(2)}%`, pad.left + plotW + 6, py);
    }

    // Hourly vertical lines: 09:00, 10:00, 11:00, 12:00, 13:00, 13:30
    ctx.fillStyle = cssVar("--canvas-text");
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (const hr of ["09:00", "10:00", "11:00", "12:00", "13:00", "13:30"]) {
      const px = toX(hr);
      ctx.strokeStyle = cssVar("--canvas-grid");
      ctx.beginPath();
      ctx.moveTo(px, pad.top);
      ctx.lineTo(px, pad.top + mainH);
      ctx.stroke();
      ctx.globalAlpha = 0.75;
      ctx.fillText(hr, px, subTop + subH + 6);
      ctx.globalAlpha = 1;
    }

    ctx.strokeStyle = cssVar("--canvas-grid");
    ctx.strokeRect(pad.left, pad.top, plotW, mainH);
    ctx.strokeRect(pad.left, subTop, plotW, subH);

    const lastBar = bars[bars.length - 1];
    const isOverallUp = lastBar[1] >= prevClose;
    const mainLineCol = isOverallUp ? "#ef4444" : "#22c55e";
    const zeroY = toYP(prevClose);

    // Subtle shaded area to prevClose
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.left, pad.top, plotW, mainH);
    ctx.clip();

    const grad = ctx.createLinearGradient(0, pad.top, 0, pad.top + mainH);
    if (isOverallUp) {
      grad.addColorStop(0, "rgba(239, 68, 68, 0.24)");
      grad.addColorStop(1, "rgba(239, 68, 68, 0.01)");
    } else {
      grad.addColorStop(0, "rgba(34, 197, 94, 0.01)");
      grad.addColorStop(1, "rgba(34, 197, 94, 0.24)");
    }
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(toX(bars[0][0]), zeroY);
    bars.forEach((b) => ctx.lineTo(toX(b[0]), toYP(b[1])));
    ctx.lineTo(toX(lastBar[0]), zeroY);
    ctx.closePath();
    ctx.fill();

    // VWAP Line (均價線)
    ctx.strokeStyle = "#f59e0b";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    bars.forEach((b, i) => {
      const px = toX(b[0]);
      const py = toYP(b[2]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Intraday Price Line
    ctx.strokeStyle = mainLineCol;
    ctx.lineWidth = 2.1;
    ctx.beginPath();
    bars.forEach((b, i) => {
      const px = toX(b[0]);
      const py = toYP(b[1]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // High / Low Callout Badges
    ctx.font = "700 10.5px -apple-system, sans-serif";
    ctx.fillStyle = "#f87171";
    ctx.textAlign = "center";
    ctx.fillText(`最高 ${hiPrice.toFixed(2)}`, toX(bars[hiIdx][0]), Math.max(pad.top + 10, toYP(hiPrice) - 8));
    ctx.fillStyle = "#34d399";
    ctx.fillText(`最低 ${loPrice.toFixed(2)}`, toX(bars[loIdx][0]), Math.min(pad.top + mainH - 6, toYP(loPrice) + 13));
    ctx.restore();

    // Minute Volume Bars
    const maxV = Math.max(10, ...bars.map((b) => b[3])) * 1.12;
    const barW = Math.max(1.3, (plotW / 270) * 0.8);
    bars.forEach((b, i) => {
      const px = toX(b[0]);
      const v = b[3];
      const h = (v / maxV) * subH;
      const prevP = i > 0 ? bars[i - 1][1] : prevClose;
      ctx.fillStyle = b[1] >= prevP ? "rgba(239,68,68,0.72)" : "rgba(34,197,94,0.72)";
      ctx.fillRect(px - barW / 2, subTop + subH - h, barW, Math.max(1, h));
    });

    // Hover crosshair
    const hIdx =
      mState.techHoverIdx !== null && mState.techHoverIdx >= 0 && mState.techHoverIdx < bars.length
        ? mState.techHoverIdx
        : bars.length - 1;
    const hb = bars[hIdx];

    if (mState.techHoverIdx !== null) {
      const hPx = toX(hb[0]);
      const hPy = toYP(hb[1]);
      ctx.strokeStyle = "rgba(148, 163, 184, 0.55)";
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(hPx, pad.top);
      ctx.lineTo(hPx, subTop + subH);
      ctx.moveTo(pad.left, hPy);
      ctx.lineTo(pad.left + plotW, hPy);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.restore();

    const diff = hb[1] - prevClose;
    const diffPct = prevClose > 0 ? (diff / prevClose) * 100 : 0;
    const totalLots = bars.reduce((acc, b) => acc + (b[3] || 0), 0);

    dom.techReadout.innerHTML = `
      <strong>${intra.date} ${hb[0]}</strong>
      <span>成交 <b class="${vCls(diff)}">${hb[1].toFixed(2)} (${fmtSigned(diff, 2)} / ${fmtSigned(diffPct, 2, "%")})</b></span>
      <span style="color:#f59e0b;font-weight:700">均價 ${hb[2].toFixed(2)}</span>
      <span>昨收 <b>${prevClose.toFixed(2)}</b></span>
      <span>單分量 <b>${hb[3].toLocaleString()} 張</b></span>
      <span>累計量 <b>${totalLots.toLocaleString()} 張</b></span>
    `;

    mState.techRenderCache = { mode: "intraday", pad, plotW, bars, timeToMin };
  }

  // Draw 60-Day Institutional Flow vs Price Chart
  function drawInstFlowChart() {
    const d = mState.data;
    const canvas = dom.chipsCanvas;
    if (!d || !canvas) return;
    const inst = (d.institutional || []).slice(-60);

    dom.techReadout.innerHTML = `
      <strong>近 60 個交易日三大法人買賣超對照</strong>
      <span style="color:#38bdf8;font-weight:700">━ 收盤價（右軸・元）</span>
      <span class="val-pos">■ 法人單日淨買超（左軸・億元）</span>
      <span class="val-neg">■ 法人單日淨賣超（左軸・億元）</span>
    `;

    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(280, Math.floor(rect.width));
    const height = Math.max(260, Math.floor(rect.height));
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);

    const ctx = canvas.getContext("2d");
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = cssVar("--canvas-bg");
    ctx.fillRect(0, 0, width, height);

    if (inst.length < 2) {
      ctx.restore();
      return;
    }

    const pad = { left: 52, right: 54, top: 16, bottom: 28 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    const maxAbsFlow = Math.max(0.05, ...inst.map((r) => Math.abs(r.tot || 0))) * 1.15;
    const prices = inst.map((r) => r.c).filter(Boolean);
    const minP = (prices.length ? Math.min(...prices) : 10) * 0.98;
    const maxP = (prices.length ? Math.max(...prices) : 20) * 1.02;

    const zeroY = pad.top + plotH / 2;
    const toYF = (v) => zeroY - (v / maxAbsFlow) * (plotH / 2);
    const toYP = (p) => pad.top + (1 - (p - minP) / Math.max(0.1, maxP - minP)) * plotH;

    ctx.strokeStyle = cssVar("--canvas-axis");
    ctx.beginPath();
    ctx.moveTo(pad.left, zeroY);
    ctx.lineTo(pad.left + plotW, zeroY);
    ctx.stroke();

    const stepX = plotW / inst.length;
    const barW = Math.max(3, stepX * 0.62);
    inst.forEach((r, idx) => {
      const cx = pad.left + stepX * (idx + 0.5);
      const fv = r.tot || 0;
      const py = toYF(fv);
      ctx.fillStyle = fv >= 0 ? "rgba(248, 113, 113, 0.78)" : "rgba(52, 211, 153, 0.78)";
      ctx.fillRect(cx - barW / 2, Math.min(zeroY, py), barW, Math.max(1.5, Math.abs(zeroY - py)));

      if (idx % 12 === 0 || idx === inst.length - 1) {
        ctx.fillStyle = cssVar("--canvas-text");
        ctx.font = "10.5px -apple-system, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(r.d.slice(5), cx, pad.top + plotH + 14);
      }
    });

    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    let pen = false;
    inst.forEach((r, idx) => {
      if (r.c) {
        const cx = pad.left + stepX * (idx + 0.5);
        const py = toYP(r.c);
        if (!pen) {
          ctx.moveTo(cx, py);
          pen = true;
        } else ctx.lineTo(cx, py);
      }
    });
    ctx.stroke();

    ctx.fillStyle = cssVar("--canvas-text");
    ctx.font = "10.5px -apple-system, sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(`+${maxAbsFlow.toFixed(1)}億`, pad.left - 5, pad.top + 8);
    ctx.fillText("0", pad.left - 5, zeroY + 3);
    ctx.fillText(`-${maxAbsFlow.toFixed(1)}億`, pad.left - 5, pad.top + plotH);

    ctx.textAlign = "left";
    ctx.fillStyle = "#38bdf8";
    ctx.fillText(`${maxP.toFixed(1)}元`, pad.left + plotW + 5, pad.top + 8);
    ctx.fillText(`${minP.toFixed(1)}元`, pad.left + plotW + 5, pad.top + plotH);
    ctx.restore();

    mState.techRenderCache = null;
  }

  function renderTechCanvas() {
    dom.klineControls.hidden = mState.techMode !== "kline";
    if (mState.techMode === "kline") drawKlineTechnicalChart();
    else if (mState.techMode === "intraday") drawIntradayChart();
    else drawInstFlowChart();
  }

  function renderChipsTab() {
    const d = mState.data;
    if (!d) return;
    const inst = (d.institutional || []).slice(-60);

    const sumRange = (arr, n, key) => arr.slice(-n).reduce((acc, r) => acc + (r[key] || 0), 0);
    const tot5 = sumRange(inst, 5, "tot");
    const tot20 = sumRange(inst, 20, "tot");
    const f20 = sumRange(inst, 20, "f");
    const t20 = sumRange(inst, 20, "t");

    dom.chipsKpis.innerHTML = `
      <div class="kpi-box"><div class="kpi-label">近 5 日三大法人合計</div><div class="kpi-val ${vCls(tot5)}">${fmtSigned(tot5, 2, " 億")}</div></div>
      <div class="kpi-box"><div class="kpi-label">近 20 日三大法人合計</div><div class="kpi-val ${vCls(tot20)}">${fmtSigned(tot20, 2, " 億")}</div></div>
      <div class="kpi-box"><div class="kpi-label">近 20 日外資累計</div><div class="kpi-val ${vCls(f20)}">${fmtSigned(f20, 2, " 億")}</div></div>
      <div class="kpi-box"><div class="kpi-label">近 20 日投信累計</div><div class="kpi-val ${vCls(t20)}">${fmtSigned(t20, 2, " 億")}</div></div>
    `;

    renderTechCanvas();

    dom.chipsTbody.innerHTML = [...inst]
      .reverse()
      .slice(0, 20)
      .map(
        (r) => `
        <tr>
          <td>${r.d}</td>
          <td class="num">${fmtNum(r.c, 2)}</td>
          <td class="num ${vCls(r.chg)}">${fmtSigned(r.chg, 2)}</td>
          <td class="num ${vCls(r.tot)}">${fmtSigned(r.tot, 2)}</td>
          <td class="num ${vCls(r.f)}">${fmtSigned(r.f, 2)}</td>
          <td class="num ${vCls(r.t)}">${fmtSigned(r.t, 2)}</td>
          <td class="num ${vCls(r.dl)}">${fmtSigned(r.dl, 2)}</td>
        </tr>
      `
      )
      .join("");
  }

  // TAB 3: Fundamentals (EPS & Monthly Revenue)
  function drawBarLineChart(canvas, items, barKey, lineKey, barUnit, lineUnit, barPositiveOnly = false) {
    if (!canvas || !items || items.length === 0) return;
    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(260, Math.floor(rect.width));
    const height = Math.max(180, Math.floor(rect.height));
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);

    const ctx = canvas.getContext("2d");
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = cssVar("--canvas-bg");
    ctx.fillRect(0, 0, width, height);

    const pad = { left: 48, right: 48, top: 16, bottom: 28 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    const barVals = items.map((x) => x[barKey] ?? 0);
    const lineVals = items.map((x) => x[lineKey]).filter((v) => v !== null && v !== undefined);

    let minB = barPositiveOnly ? 0 : Math.min(0, ...barVals);
    let maxB = Math.max(0.1, ...barVals);
    if (minB < 0) minB *= 1.12;
    maxB *= 1.14;

    let minL = lineVals.length ? Math.min(...lineVals) : 0;
    let maxL = lineVals.length ? Math.max(...lineVals) : 10;
    if (minL === maxL) {
      minL -= 5;
      maxL += 5;
    } else {
      const sp = maxL - minL;
      minL -= sp * 0.1;
      maxL += sp * 0.12;
    }

    const toYB = (v) => pad.top + (1 - (v - minB) / (maxB - minB)) * plotH;
    const toYL = (v) => pad.top + (1 - (v - minL) / (maxL - minL)) * plotH;

    ctx.strokeStyle = cssVar("--canvas-grid");
    ctx.fillStyle = cssVar("--canvas-text");
    ctx.font = "10.5px -apple-system, sans-serif";
    for (let g = 0; g <= 3; g++) {
      const py = pad.top + (plotH * g) / 3;
      ctx.beginPath();
      ctx.moveTo(pad.left, py);
      ctx.lineTo(pad.left + plotW, py);
      ctx.stroke();

      const bv = maxB - ((maxB - minB) * g) / 3;
      const lv = maxL - ((maxL - minL) * g) / 3;
      ctx.globalAlpha = 0.75;
      ctx.textAlign = "right";
      ctx.fillText(`${bv.toFixed(1)}`, pad.left - 5, py + 3);
      ctx.textAlign = "left";
      ctx.fillText(`${lv.toFixed(0)}${lineUnit}`, pad.left + plotW + 5, py + 3);
      ctx.globalAlpha = 1;
    }

    const stepX = plotW / items.length;
    const barW = Math.max(5, Math.min(26, stepX * 0.56));
    const zeroY = toYB(0);

    items.forEach((it, idx) => {
      const cx = pad.left + stepX * (idx + 0.5);
      const bv = it[barKey] ?? 0;
      const py = toYB(bv);
      ctx.fillStyle = bv >= 0 ? "rgba(56, 189, 248, 0.72)" : "rgba(52, 211, 153, 0.72)";
      const top = Math.min(zeroY, py);
      const h = Math.max(2, Math.abs(zeroY - py));
      ctx.fillRect(cx - barW / 2, top, barW, h);

      const stride = items.length > 16 ? 3 : 2;
      if (idx % stride === 0 || idx === items.length - 1) {
        ctx.fillStyle = cssVar("--canvas-text");
        ctx.globalAlpha = 0.75;
        ctx.textAlign = "center";
        const lbl = (it.quarter || it.ym || it.d || "").slice(2);
        ctx.fillText(lbl, cx, pad.top + plotH + 14);
        ctx.globalAlpha = 1;
      }
    });

    ctx.strokeStyle = "#f59e0b";
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    let pen = false;
    items.forEach((it, idx) => {
      const lv = it[lineKey];
      if (lv !== null && lv !== undefined) {
        const cx = pad.left + stepX * (idx + 0.5);
        const py = toYL(lv);
        if (!pen) {
          ctx.moveTo(cx, py);
          pen = true;
        } else ctx.lineTo(cx, py);
      }
    });
    ctx.stroke();

    items.forEach((it, idx) => {
      const lv = it[lineKey];
      if (lv !== null && lv !== undefined) {
        const cx = pad.left + stepX * (idx + 0.5);
        const py = toYL(lv);
        ctx.fillStyle = "#f59e0b";
        ctx.beginPath();
        ctx.arc(cx, py, 2.8, 0, Math.PI * 2);
        ctx.fill();
      }
    });

    ctx.restore();
  }

  function renderFundamentalsTab() {
    const d = mState.data;
    if (!d) return;

    const qList = d.quarterly || [];
    const mList = (d.monthly_revenue || []).slice(-24);

    drawBarLineChart(dom.epsCanvas, qList, "eps", "ttm_eps", "元", "");
    drawBarLineChart(dom.revCanvas, mList, "revenue_yi", "yoy_pct", "億", "%", true);

    dom.quarterTbody.innerHTML = [...qList]
      .reverse()
      .slice(0, 12)
      .map(
        (q) => `
        <tr>
          <td><strong>${q.quarter}</strong></td>
          <td class="num ${vCls(q.eps)}">${fmtNum(q.eps, 2)}</td>
          <td class="num">${fmtNum(q.ttm_eps, 2)}</td>
          <td class="num ${vCls(q.eps_yoy)}">${fmtSigned(q.eps_yoy, 1, "%")}</td>
          <td class="num">${fmtNum(q.revenue_yi, 2)}</td>
          <td class="num">${fmtNum(q.gross_margin, 1, "%")}</td>
          <td class="num">${fmtNum(q.op_margin, 1, "%")}</td>
        </tr>
      `
      )
      .join("");

    dom.monthRevTbody.innerHTML = [...(d.monthly_revenue || [])]
      .reverse()
      .slice(0, 12)
      .map(
        (m) => `
        <tr>
          <td><strong>${m.ym}</strong></td>
          <td class="num">${fmtNum(m.revenue_yi, 2)}</td>
          <td class="num ${vCls(m.mom_pct)}">${fmtSigned(m.mom_pct, 1, "%")}</td>
          <td class="num ${vCls(m.yoy_pct)}">${fmtSigned(m.yoy_pct, 1, "%")}</td>
          <td class="num ${vCls(m.ytd_yoy_pct)}">${fmtSigned(m.ytd_yoy_pct, 1, "%")}</td>
        </tr>
      `
      )
      .join("");
  }

  function renderNewsTab() {
    const d = mState.data;
    if (!d) return;
    const allNews = d.news || [];
    const kw = mState.newsFilter;
    const regex = kw ? new RegExp(kw, "i") : null;
    const list = regex ? allNews.filter((n) => regex.test(n.title)) : allNews;

    if (list.length === 0) {
      dom.newsList.innerHTML = `<div style="padding:24px;text-align:center;color:var(--text-secondary)">目前無符合此關鍵字的近期新聞</div>`;
      return;
    }

    dom.newsList.innerHTML = list
      .map(
        (n) => `
        <a class="sm-news-item" href="${n.url}" target="_blank" rel="noopener noreferrer">
          <div class="sm-news-title">${n.title}</div>
          <div class="sm-news-meta">
            <span class="sm-news-src">${n.source}</span>
            <span>${n.published_at}</span>
            <span style="margin-left:auto;color:var(--accent)">閱讀原文 ↗</span>
          </div>
        </a>
      `
      )
      .join("");
  }

  function renderActiveTab() {
    dom.panelVal.hidden = mState.activeTab !== "valuation";
    dom.panelFund.hidden = mState.activeTab !== "fundamentals";
    dom.panelNews.hidden = mState.activeTab !== "news";
    dom.panelChips.hidden = mState.activeTab !== "chips";

    requestAnimationFrame(() => {
      if (mState.activeTab === "valuation") drawValuationChart();
      else if (mState.activeTab === "fundamentals") renderFundamentalsTab();
      else if (mState.activeTab === "news") renderNewsTab();
      else if (mState.activeTab === "chips") renderChipsTab();
    });
  }

  function renderPeersBar() {
    const peers = mState.peerContext || mState.data?.sectors?.[0]?.peers;
    if (!peers || peers.length <= 1) {
      dom.peersBar.hidden = true;
      return;
    }
    const secName = mState.data?.sectors?.[0]?.name || "同板塊成分股";
    dom.peersBar.hidden = false;
    dom.peersBar.innerHTML =
      `<span class="peer-lbl">${secName}快速切換：</span>` +
      peers
        .map(
          (p) =>
            `<button type="button" class="peer-pill ${p.code === mState.code ? "active" : ""}" data-peer-code="${p.code}">${p.code} ${p.name}</button>`
        )
        .join("");
  }

  function buildStaticFallbackPayload(code) {
    const raw = window.__TW_MARKET_FLOW__;
    if (!raw || !raw.stock_daily || !raw.stock_daily[code]) return null;
    const sd = raw.stock_daily[code];
    const dates = raw.dates || [];
    const n = dates.length;
    let name = code;
    let market = "TWSE";
    const sectors = [];
    for (const sec of raw.sectors || []) {
      const found = sec.stocks.find((st) => st.code === code);
      if (found) {
        name = found.name;
        market = found.market || "TWSE";
        sectors.push({ id: sec.id, name: sec.name, category: sec.category, peers: sec.stocks });
      }
    }
    const inst = [];
    for (let i = 0; i < n; i++) {
      inst.push({
        d: dates[i],
        c: sd.c[i],
        chg: sd.p[i],
        f: Number((sd.f[i] / 10000).toFixed(3)),
        t: Number((sd.t[i] / 10000).toFixed(3)),
        dl: Number((sd.d[i] / 10000).toFixed(3)),
        tot: Number((sd.a[i] / 10000).toFixed(3)),
      });
    }
    const lastC = sd.c[n - 1] || null;
    const lastChg = sd.p[n - 1] || 0;
    const prevC = lastC !== null ? lastC - lastChg : null;
    const prices = sd.c.filter((v) => v !== null && v > 0);
    const ohlcv = dates
      .map((d, idx) => (sd.c[idx] ? [d, sd.c[idx], sd.c[idx], sd.c[idx], sd.c[idx], 0] : null))
      .filter(Boolean);

    return {
      ok: true,
      static_mode: true,
      code,
      name,
      market,
      symbol: market === "TPEX" ? `${code}.TWO` : `${code}.TW`,
      sectors,
      quote: {
        price: lastC,
        change: lastChg,
        change_pct: prevC && prevC > 0 ? Number(((lastChg / prevC) * 100).toFixed(2)) : null,
        market_cap_yi: null,
        high_52w: prices.length ? Math.max(...prices) : null,
        low_52w: prices.length ? Math.min(...prices) : null,
        current_pe: null,
        forward_pe: null,
        pbr: null,
        dividend_yield: null,
        ttm_eps: null,
      },
      quality: {},
      valuation_series: [],
      ohlcv_5y: ohlcv,
      intraday: {},
      quarterly: [],
      monthly_revenue: [],
      news: [
        {
          title: `前往 Yahoo奇摩股市查看 ${code} ${name} 即時當日走勢與技術 K 線`,
          source: "Yahoo奇摩股市",
          published_at: "外部快捷連結",
          url: `https://tw.stock.yahoo.com/quote/${code}.${market === "TPEX" ? "TWO" : "TW"}/technical-analysis`,
        },
        {
          title: `前往 鉅亨網 Anue 查看 ${code} ${name} 月營收、EPS 與本益比河流`,
          source: "鉅亨網台股",
          published_at: "外部快捷連結",
          url: `https://invest.cnyes.com/twstock/TWS/${code}/fundamentals`,
        },
        {
          title: `前往 Google 新聞搜尋「${code} ${name}」最新即時新聞`,
          source: "Google 財經新聞",
          published_at: "外部快捷連結",
          url: `https://news.google.com/search?q=${encodeURIComponent(code + " " + name)}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`,
        },
      ],
      institutional: inst,
    };
  }

  async function openStockModal(code, peerList = null, forceRefresh = false) {
    if (!code) return;
    mState.code = String(code).trim().toUpperCase();
    if (peerList) mState.peerContext = peerList;
    mState.techHoverIdx = null;

    dom.overlay.hidden = false;
    document.body.style.overflow = "hidden";
    dom.loadingState.hidden = false;
    dom.bodyContent.hidden = true;
    dom.stockName.textContent = mState.code;
    dom.stockSymbol.textContent = "載入中…";
    dom.loadingText.textContent = `正在載入 ${mState.code} 當日走勢、5年K線、本益比河流、營收EPS與新聞…`;

    try {
      let data = null;
      try {
        const url = `/api/stock/${encodeURIComponent(mState.code)}${forceRefresh ? "?refresh=1" : ""}`;
        const resp = await fetch(url);
        if (resp.ok) {
          const js = await resp.json();
          if (js && js.ok) data = js;
        }
      } catch (_) {
        // Fallback below for static GitHub Pages mode
      }

      if (!data) {
        data = buildStaticFallbackPayload(mState.code);
        if (data) {
          mState.activeTab = "chips";
          mState.techMode = "inst_flow";
          dom.tabsNav
            .querySelectorAll(".sm-tab-btn")
            .forEach((b) => b.classList.toggle("active", b.dataset.smtab === "chips"));
          dom.techViewMode
            .querySelectorAll(".seg-btn")
            .forEach((b) => b.classList.toggle("active", b.dataset.tmode === "inst_flow"));
        }
      }

      if (!data) {
        throw new Error("目前為純靜態雲端網頁模式，僅支援預載成分股籌碼或請於本機 server.py 開啟完整 5 年資料庫");
      }

      mState.data = data;
      dom.stockName.textContent = data.name || data.code;
      dom.stockSymbol.textContent = data.symbol;
      dom.sectorTags.innerHTML = (data.sectors || [])
        .map((s) => `<span class="sm-sec-chip">${s.category}・${s.name}</span>`)
        .join("");

      renderPeersBar();
      dom.loadingState.hidden = true;
      dom.bodyContent.hidden = false;

      renderSidebarsAndAnalyst();
      if (data.static_mode) {
        dom.analystText.innerHTML = `【雲端靜態看盤模式】目前顯示本資料庫近 85 日三大法人籌碼明細；完整 5 年本益比河流與 1 分鐘走勢可切至「📰 個股新聞」點擊 Yahoo股市／鉅亨網外部快捷連結查看，或於本機 Mac 開啟。`;
      }
      renderActiveTab();
    } catch (err) {
      dom.loadingText.textContent = `無法取得 ${mState.code} 個股深度資料：${err.message}`;
    }
  }

  function closeStockModal() {
    dom.overlay.hidden = true;
    document.body.style.overflow = "";
    dom.valTooltip.hidden = true;
  }

  function bindModalEvents() {
    dom.btnClose.addEventListener("click", closeStockModal);
    dom.overlay.addEventListener("click", (e) => {
      if (e.target === dom.overlay) closeStockModal();
    });
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !dom.overlay.hidden) closeStockModal();
    });

    dom.btnRefresh.addEventListener("click", () => {
      if (mState.code) openStockModal(mState.code, mState.peerContext, true);
    });

    dom.peersBar.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-peer-code]");
      if (!btn) return;
      openStockModal(btn.dataset.peerCode, mState.peerContext, false);
    });

    // Main Tabs
    dom.tabsNav.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-smtab]");
      if (!btn) return;
      mState.activeTab = btn.dataset.smtab;
      dom.tabsNav.querySelectorAll(".sm-tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderActiveTab();
    });

    // Valuation Chart Controls
    dom.valChartType.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-vtype]");
      if (!btn) return;
      mState.valType = btn.dataset.vtype;
      dom.valChartType.querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
      drawValuationChart();
    });

    dom.valFreq.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-vfreq]");
      if (!btn) return;
      mState.valFreq = btn.dataset.vfreq;
      dom.valFreq.querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderSidebarsAndAnalyst();
      drawValuationChart();
    });

    dom.valYears.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-vyears]");
      if (!btn) return;
      mState.valYears = Number(btn.dataset.vyears) || 2;
      dom.valYears.querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderSidebarsAndAnalyst();
      drawValuationChart();
    });

    // Technical / Intraday / Institutional View Mode & Timeframe Controls
    dom.techViewMode.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-tmode]");
      if (!btn) return;
      mState.techMode = btn.dataset.tmode;
      mState.techHoverIdx = null;
      dom.techViewMode.querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderTechCanvas();
    });

    dom.klineRange.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-krange]");
      if (!btn) return;
      const yrs = Number(btn.dataset.krange) || 1;
      mState.kRangeYears = yrs;
      mState.techHoverIdx = null;
      dom.klineRange.querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b === btn));

      // Smart default candle frequency when switching multi-year range (user can still override manually)
      const autoFreq = yrs >= 3 ? "W" : "D";
      mState.kFreq = autoFreq;
      dom.klineFreq
        .querySelectorAll(".seg-btn")
        .forEach((b) => b.classList.toggle("active", b.dataset.kfreq === autoFreq));
      renderTechCanvas();
    });

    dom.klineFreq.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-kfreq]");
      if (!btn) return;
      mState.kFreq = btn.dataset.kfreq;
      mState.techHoverIdx = null;
      dom.klineFreq.querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderTechCanvas();
    });

    dom.subIndicator.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-subind]");
      if (!btn) return;
      mState.subInd = btn.dataset.subind;
      dom.subIndicator.querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderTechCanvas();
    });

    // Crosshair hover on Technical / Intraday Canvas
    dom.chipsCanvas.addEventListener("mousemove", (e) => {
      const rc = mState.techRenderCache;
      if (!rc) return;
      const rect = dom.chipsCanvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const ratio = (x - rc.pad.left) / rc.plotW;
      if (ratio < 0 || ratio > 1) {
        if (mState.techHoverIdx !== null) {
          mState.techHoverIdx = null;
          renderTechCanvas();
        }
        return;
      }

      if (rc.mode === "kline") {
        const idx = Math.max(0, Math.min(rc.count - 1, Math.floor(ratio * rc.count)));
        if (idx !== mState.techHoverIdx) {
          mState.techHoverIdx = idx;
          drawKlineTechnicalChart();
        }
      } else if (rc.mode === "intraday") {
        const targetMin = ratio * 270;
        let bestIdx = 0;
        let bestDist = Infinity;
        rc.bars.forEach((b, i) => {
          const dMin = Math.abs(rc.timeToMin(b[0]) - targetMin);
          if (dMin < bestDist) {
            bestDist = dMin;
            bestIdx = i;
          }
        });
        if (bestIdx !== mState.techHoverIdx) {
          mState.techHoverIdx = bestIdx;
          drawIntradayChart();
        }
      }
    });

    dom.chipsCanvas.addEventListener("mouseleave", () => {
      if (mState.techHoverIdx !== null) {
        mState.techHoverIdx = null;
        renderTechCanvas();
      }
    });

    // Valuation Canvas Hover Tooltip
    dom.valCanvas.addEventListener("mousemove", (e) => {
      const pts = mState.valPlotPoints;
      const geom = mState.valPlotGeom;
      if (!pts || pts.length < 2 || !geom) return;

      const rect = dom.valCanvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const ratio = (x - geom.pad.left) / geom.plotW;
      if (ratio < -0.02 || ratio > 1.02) {
        dom.valTooltip.hidden = true;
        return;
      }
      const idx = Math.max(0, Math.min(pts.length - 1, Math.round(ratio * (pts.length - 1))));
      const pt = pts[idx];
      const st = geom.stats;

      let bandsHtml = "";
      if (st.valid && pt.eps && pt.eps > 0 && mState.valType === "river") {
        bandsHtml = `<div style="margin-top:4px;padding-top:4px;border-top:1px dashed rgba(148,163,184,0.25)">
          均值價 (${st.mean.toFixed(1)}x)：<strong>${(pt.eps * st.mean).toFixed(1)} 元</strong><br/>
          -1SD ~ +1SD：${(pt.eps * st.bandMultiples.m1).toFixed(1)} ~ ${(pt.eps * st.bandMultiples.p1).toFixed(1)} 元
        </div>`;
      }

      dom.valTooltip.innerHTML = `
        <div style="font-weight:700;margin-bottom:3px">${pt.d}</div>
        <div>收盤價：<strong>${fmtNum(pt.c, 2)} 元</strong></div>
        <div>當期本益比：<strong>${pt.pe ? `${pt.pe.toFixed(2)}x` : "--"}</strong></div>
        <div>近四季 EPS：<strong>${fmtNum(pt.eps, 2)} 元</strong></div>
        ${bandsHtml}
      `;
      dom.valTooltip.hidden = false;

      const ttW = dom.valTooltip.offsetWidth || 200;
      let left = x + 14;
      if (left + ttW > rect.width - 10) left = x - ttW - 14;
      dom.valTooltip.style.left = `${Math.max(8, left)}px`;
      dom.valTooltip.style.top = `14px`;
    });

    dom.valCanvas.addEventListener("mouseleave", () => {
      dom.valTooltip.hidden = true;
    });

    dom.newsFilterBar.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-nkw]");
      if (!btn) return;
      mState.newsFilter = btn.dataset.nkw;
      dom.newsFilterBar.querySelectorAll(".btn-mini").forEach((b) => b.classList.toggle("active", b === btn));
      renderNewsTab();
    });

    window.addEventListener("resize", () => {
      if (!dom.overlay.hidden) renderActiveTab();
    });
  }

  bindModalEvents();
  window.openStockModal = openStockModal;
})();
