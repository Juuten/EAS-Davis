// app.js — P15 Capstone
// Extend dari P14 yang sudah jalan: tambah zona SCR + storyEngine
// Semua fungsi P14 tetap ada, ditambah fungsi baru untuk story

// ── Helper: parse angka (koma sebagai desimal) ────────────────
function parseNum(val) {
  if (val === undefined || val === null || val === "") return 0;
  const cleaned = String(val).trim().replace(",", ".");
  const num = parseFloat(cleaned);
  return isNaN(num) ? 0 : num;
}

// ── Helper: parse tanggal ─────────────────────────────────────
function parseDate(str) {
  if (!str) return null;
  const d = new Date(str.trim().replace(" ", "T"));
  return isNaN(d.getTime()) ? null : d;
}

// ── Variabel global ───────────────────────────────────────────
let rawData = [];
let summaryStats = {};
let currentAnomalies = {};

const gTooltip = d3.select("body").append("div").attr("class", "d3-tooltip");

// ── Entry point ───────────────────────────────────────────────
d3.csv("sales.csv").then(async function (data) {
  // == FASE 1: DATA ==
  rawData = data
    .map((d) => ({
      orderId: d["SalesOrderID"],
      product: d["ProductName"],
      category: d["Category"],
      subcat: d["SubCategory"],
      region: d["Territory"],
      segment: d["Segment"],
      sales: parseNum(d["Sales"]),
      profit: parseNum(d["Profit"]),
      quantity: parseNum(d["Qty"]),
      orderDate: parseDate(d["OrderDate"]),
    }))
    .filter((d) => !isNaN(d.sales) && !isNaN(d.profit) && d.orderDate !== null);

  // == FASE 2: HITUNG STATISTIK ==
  summaryStats = computeSummary(rawData);
  currentAnomalies = detectAllAnomalies(rawData);

  // == FASE 3: RENDER VISUAL (sinkron — tampil dulu) ==
  displaySummaryCards(summaryStats);
  dispatchDataReady(summaryStats);

  // Chart lama dari P14
  renderCategoryChart(rawData);
  renderRegionChart(rawData);

  // Chart subcat dengan anomaly highlight
  const anomalyMap = buildAnomalyMap(currentAnomalies);
  renderSubcatChart(rawData, anomalyMap);

  // Chart tambahan baru
  renderScatterPlot(rawData);
  renderTrendChart(rawData);
  renderTopProductsChart(rawData);

  // Alert panel
  const sevCount = countSeverity(currentAnomalies);
  document.getElementById("badge-severe").textContent = sevCount.severe + " Kritis";
  document.getElementById("badge-warning").textContent = sevCount.warning + " Peringatan";
  renderRawAnomalies(currentAnomalies);

  // Model badge
  const modelName = CONFIG.AI_PROVIDER === "ollama" ? CONFIG.OLLAMA_MODEL : CONFIG.GROQ_MODEL;
  const mb = document.getElementById("model-badge");
  if (mb) mb.textContent = modelName;

  // == FASE 4: AI NARASI (asinkron — isi saat siap) ==
  // Jalankan paralel untuk title + story. Insight TIDAK dipanggil otomatis —
  // user harus klik tombol "Minta Insight" untuk memicu `requestInsight()`.
  Promise.allSettled([generateTitle(summaryStats, currentAnomalies), generateStory(summaryStats, currentAnomalies)]).then(([titleResult, storyResult]) => {
    // Isi judul naratif
    if (titleResult.status === "fulfilled") {
      const el = document.getElementById("narrative-title");
      if (el) {
        el.textContent = titleResult.value.trim();
        el.classList.add("loaded");
      }
    }

    // Isi zona SCR
    if (storyResult.status === "fulfilled") {
      const scr = parseStoryResponse(storyResult.value);
      fillZone("setup-text", scr.setup);
      fillZone("conflict-text", scr.conflict);
      fillZone("resolution-text", scr.resolution);
    }
  });
});

// ── fillZone: isi elemen teks dengan animasi ──────────────────
function fillZone(id, text) {
  const el = document.getElementById(id);
  if (!el || !text) return;
  el.textContent = text;
  el.classList.add("ai-loaded");
}

// ── computeSummary ────────────────────────────────────────────
function computeSummary(data) {
  const totalSales = d3.sum(data, (d) => d.sales);
  const totalProfit = d3.sum(data, (d) => d.profit);
  const totalQuantity = d3.sum(data, (d) => d.quantity);
  const margin = ((totalProfit / totalSales) * 100).toFixed(1);
  const totalOrders = new Set(data.map((d) => d.orderId)).size;

  const byCategory = d3.rollup(
    data,
    (v) => ({ sales: d3.sum(v, (d) => d.sales), profit: d3.sum(v, (d) => d.profit) }),
    (d) => d.category,
  );

  const catArray = [...byCategory.entries()].map(([cat, v]) => ({
    category: cat,
    sales: v.sales,
    profit: v.profit,
    margin: ((v.profit / v.sales) * 100).toFixed(1),
  }));
  catArray.sort((a, b) => b.margin - a.margin);

  const byRegion = d3.rollup(
    data,
    (v) => ({ sales: d3.sum(v, (d) => d.sales), profit: d3.sum(v, (d) => d.profit) }),
    (d) => d.region,
  );
  const regionArray = [...byRegion.entries()]
    .map(([r, v]) => ({
      region: r,
      sales: v.sales,
      profit: v.profit,
      margin: v.sales > 0 ? ((v.profit / v.sales) * 100).toFixed(1) : "0.0",
    }))
    .sort((a, b) => b.sales - a.sales);

  return {
    totalSales: totalSales.toFixed(2),
    totalProfit: totalProfit.toFixed(2),
    totalQuantity: totalQuantity,
    overallMargin: margin,
    totalOrders: totalOrders,
    categories: catArray,
    regions: regionArray,
    bestCategory: catArray[0],
    worstCategory: catArray[catArray.length - 1],
  };
}

// ── displaySummaryCards ───────────────────────────────────────
function displaySummaryCards(stats) {
  const cards = [
    { label: "Total Sales", value: `$${(stats.totalSales / 1000000).toFixed(2)}M` },
    { label: "Total Profit", value: `$${(stats.totalProfit / 1000).toFixed(0)}K` },
    { label: "Profit Margin", value: `${stats.overallMargin}%` },
    { label: "Qty Sold", value: stats.totalQuantity.toLocaleString() },
    { label: "Total Orders", value: stats.totalOrders.toLocaleString() },
  ];
  const el = document.getElementById("summary-cards");
  if (el)
    el.innerHTML = cards
      .map(
        (c) => `
    <div class="summary-card">
      <div class="sc-label">${c.label}</div>
      <div class="sc-value">${c.value}</div>
    </div>`,
      )
      .join("");
}

// ── renderCategoryChart ───────────────────────────────────────
function renderCategoryChart(data) {
  const margin = { top: 20, right: 20, bottom: 40, left: 80 };
  const w = 400 - margin.left - margin.right;
  const h = 220 - margin.top - margin.bottom;

  const byCategory = d3
    .rollups(
      data,
      (v) => d3.sum(v, (d) => d.sales),
      (d) => d.category,
    )
    .map(([cat, val]) => ({ category: cat, sales: val }))
    .sort((a, b) => b.sales - a.sales);

  // Palet warna per kategori — distinct & vibrant
  const catColors = ["#2563eb", "#7c3aed", "#0891b2", "#059669", "#d97706"];
  const colorScale = (d) => catColors[byCategory.indexOf(d) % catColors.length];

  d3.select("#chart-category").selectAll("*").remove();
  const svg = d3
    .select("#chart-category")
    .append("svg")
    .attr("viewBox", `0 0 ${w + margin.left + margin.right} ${h + margin.top + margin.bottom}`)
    .style("width", "100%")
    .style("height", "auto")
    .append("g")
    .attr("transform", `translate(${margin.left},${margin.top})`);

  const x = d3
    .scaleLinear()
    .domain([0, d3.max(byCategory, (d) => d.sales)])
    .range([0, w]);
  const y = d3
    .scaleBand()
    .domain(byCategory.map((d) => d.category))
    .range([0, h])
    .padding(0.3);

  svg
    .selectAll(".bar")
    .data(byCategory)
    .enter()
    .append("rect")
    .attr("class", "chart-rect")
    .attr("x", 0)
    .attr("y", (d) => y(d.category))
    .attr("width", (d) => x(d.sales))
    .attr("height", y.bandwidth())
    .attr("fill", (d, i) => catColors[i % catColors.length])
    .attr("rx", 3)
    .on("mouseover", function (e, d) {
      d3.select(this).attr("stroke", "#fff").attr("stroke-width", 2).attr("filter", "brightness(1.15)");
      const sharePct = d.sales > 0 && summaryStats.totalSales > 0 ? ((d.sales / parseFloat(summaryStats.totalSales)) * 100).toFixed(1) : "0.0";
      gTooltip.style("opacity", 1).html(`
        <div class="tt-title">${d.category}</div>
        <div class="tt-row"><span class="tt-label">Sales</span><span class="tt-value tt-blue">$${(d.sales / 1000).toFixed(1)}K</span></div>
        <div class="tt-row"><span class="tt-label">Share</span><span class="tt-value">${sharePct}% total</span></div>
      `);
    })
    .on("mousemove", (e) => gTooltip.style("left", e.pageX + 15 + "px").style("top", e.pageY - 28 + "px"))
    .on("mouseout", function () {
      d3.select(this).attr("stroke", "none").attr("filter", null);
      gTooltip.style("opacity", 0);
    });

  svg.append("g").call(d3.axisLeft(y).tickSize(0)).select(".domain").remove();
  svg
    .append("g")
    .attr("transform", `translate(0,${h})`)
    .call(
      d3
        .axisBottom(x)
        .ticks(4)
        .tickFormat((d) => `$${(d / 1000).toFixed(0)}K`),
    );
}

// ── renderRegionChart ─────────────────────────────────────────
function renderRegionChart(data) {
  const margin = { top: 20, right: 20, bottom: 40, left: 80 };
  const w = 400 - margin.left - margin.right;
  const h = 200 - margin.top - margin.bottom;

  const byRegion = d3
    .rollups(
      data,
      (v) => d3.sum(v, (d) => d.profit),
      (d) => d.region,
    )
    .map(([r, p]) => ({ region: r, profit: p }))
    .sort((a, b) => b.profit - a.profit);

  d3.select("#chart-region").selectAll("*").remove();
  const svg = d3
    .select("#chart-region")
    .append("svg")
    .attr("viewBox", `0 0 ${w + margin.left + margin.right} ${h + margin.top + margin.bottom}`)
    .style("width", "100%")
    .style("height", "auto")
    .append("g")
    .attr("transform", `translate(${margin.left},${margin.top})`);

  const minProfit = d3.min(byRegion, (d) => d.profit);
  const maxProfit = d3.max(byRegion, (d) => d.profit);

  const x = d3
    .scaleLinear()
    .domain([Math.min(0, minProfit), Math.max(0, maxProfit)])
    .range([0, w]);
  const y = d3
    .scaleBand()
    .domain(byRegion.map((d) => d.region))
    .range([0, h])
    .padding(0.3);

  svg.append("line").attr("x1", x(0)).attr("x2", x(0)).attr("y1", 0).attr("y2", h).attr("stroke", "#94a3b8").attr("stroke-dasharray", "4,3");

  svg
    .selectAll(".bar")
    .data(byRegion)
    .enter()
    .append("rect")
    .attr("class", "chart-rect")
    .attr("x", (d) => (d.profit >= 0 ? x(0) : x(d.profit)))
    .attr("y", (d) => y(d.region))
    .attr("width", (d) => Math.abs(x(d.profit) - x(0)))
    .attr("height", y.bandwidth())
    .attr("fill", (d) => (d.profit >= 0 ? "#16a34a" : "#dc2626"))
    .on("mouseover", function (e, d) {
      d3.select(this).attr("stroke", "#fff").attr("stroke-width", 2).attr("filter", "brightness(1.15)");
      const statusColor = d.profit >= 0 ? "tt-green" : "tt-red";
      const statusLabel = d.profit >= 0 ? "▲ Profit" : "▼ Rugi";
      gTooltip.style("opacity", 1).html(`
        <div class="tt-title">${d.region}</div>
        <div class="tt-row"><span class="tt-label">${statusLabel}</span><span class="tt-value ${statusColor}">$${(d.profit / 1000).toFixed(1)}K</span></div>
      `);
    })
    .on("mousemove", (e) => gTooltip.style("left", e.pageX + 15 + "px").style("top", e.pageY - 28 + "px"))
    .on("mouseout", function () {
      d3.select(this).attr("stroke", "none").attr("filter", null);
      gTooltip.style("opacity", 0);
    });

  svg.append("g").call(d3.axisLeft(y).tickSize(0)).select(".domain").remove();
  svg
    .append("g")
    .attr("transform", `translate(0,${h})`)
    .call(
      d3
        .axisBottom(x)
        .ticks(4)
        .tickFormat((d) => (d < 0 ? `-$${Math.abs(d) / 1000}K` : `$${(d / 1000).toFixed(0)}K`)),
    );
}

// ── renderSubcatChart (dengan anomaly highlight) ──────────────
function renderSubcatChart(data, anomalyMap = new Map()) {
  d3.select("#chart-subcat").selectAll("*").remove();

  const margin = { top: 20, right: 40, bottom: 20, left: 120 };
  const w = 520 - margin.left - margin.right;
  const h = 420 - margin.top - margin.bottom;

  const bySubcat = d3
    .rollups(
      data,
      (v) => ({ margin: (d3.sum(v, (d) => d.profit) / d3.sum(v, (d) => d.sales)) * 100 }),
      (d) => d.subcat,
    )
    .map(([name, v]) => ({ name, margin: +v.margin.toFixed(1) }))
    .sort((a, b) => a.margin - b.margin);

  // Warna bar berdasarkan nilai margin — semantis:
  // > 30% hijau tua, > 15% hijau, > 5% biru, >= 0% kuning, < 0% oranye/merah
  const getColor = (d) => {
    // Anomali: override dengan warna anomali
    if (anomalyMap.has(d.name)) {
      const a = anomalyMap.get(d.name);
      if (a.severity === "severe") return "#dc2626";
      if (a.severity === "warning") return "#ea580c";
      return "#d97706";
    }
    // Normal: warna berdasarkan margin
    if (d.margin >= 30) return "#16a34a"; // hijau tua
    if (d.margin >= 15) return "#22c55e"; // hijau
    if (d.margin >= 5) return "#2563eb"; // biru
    if (d.margin >= 0) return "#d97706"; // kuning/oranye
    return "#dc2626"; // merah (margin negatif)
  };

  const totalW = w + margin.left + margin.right;
  const totalH = h + margin.top + margin.bottom;
  const svg = d3
    .select("#chart-subcat")
    .append("svg")
    .attr("viewBox", `0 0 ${totalW} ${totalH}`)
    .attr("preserveAspectRatio", "xMidYMid meet")
    .style("width", "100%")
    .style("height", "auto")
    .append("g")
    .attr("transform", `translate(${margin.left},${margin.top})`);

  const x = d3
    .scaleLinear()
    .domain([d3.min(bySubcat, (d) => d.margin) - 2, d3.max(bySubcat, (d) => d.margin) + 2])
    .range([0, w]);
  const y = d3
    .scaleBand()
    .domain(bySubcat.map((d) => d.name))
    .range([0, h])
    .padding(0.25);

  // Garis nol
  svg.append("line").attr("x1", x(0)).attr("x2", x(0)).attr("y1", 0).attr("y2", h).attr("stroke", "#94a3b8").attr("stroke-dasharray", "4,3").attr("stroke-width", 1);

  // Bar
  svg
    .selectAll(".bar")
    .data(bySubcat)
    .enter()
    .append("rect")
    .attr("class", "chart-rect")
    .attr("x", (d) => (d.margin >= 0 ? x(0) : x(d.margin)))
    .attr("y", (d) => y(d.name))
    .attr("width", (d) => Math.abs(x(d.margin) - x(0)))
    .attr("height", y.bandwidth())
    .attr("fill", (d) => getColor(d))
    .attr("rx", 3)
    .on("mouseover", function (e, d) {
      d3.select(this).attr("stroke", "#fff").attr("stroke-width", 2).attr("filter", "brightness(1.15)");
      const isAnomaly = anomalyMap.has(d.name);
      const anomInfo = isAnomaly ? anomalyMap.get(d.name) : null;
      const marginColor = d.margin >= 15 ? "tt-green" : d.margin >= 0 ? "tt-yellow" : "tt-red";
      const anomalyRow = isAnomaly
        ? `<div class="tt-row tt-anomaly"><span class="tt-label">Z-score</span><span class="tt-value tt-red">${anomInfo.zScore} ⚠️</span></div>
           <div class="tt-row"><span class="tt-label">Status</span><span class="tt-value tt-red">${anomInfo.severity === "severe" ? "Kritis" : "Peringatan"}</span></div>`
        : "";
      gTooltip.style("opacity", 1).html(`
        <div class="tt-title">${d.name}</div>
        <div class="tt-row"><span class="tt-label">Margin</span><span class="tt-value ${marginColor}">${d.margin}%</span></div>
        ${anomalyRow}
      `);
    })
    .on("mousemove", (e) => gTooltip.style("left", e.pageX + 15 + "px").style("top", e.pageY - 28 + "px"))
    .on("mouseout", function () {
      d3.select(this).attr("stroke", "none").attr("filter", null);
      gTooltip.style("opacity", 0);
    });

  // Label: tampilkan persentase di sisi kanan chart agar tidak menumpuk
  svg
    .selectAll(".label")
    .data(bySubcat)
    .enter()
    .append("text")
    .attr("x", () => w + 8) // letakkan di paling kanan area plot
    .attr("y", (d) => y(d.name) + y.bandwidth() / 2)
    .attr("text-anchor", "start")
    .attr("dominant-baseline", "middle")
    .attr("font-size", 10)
    .attr("fill", (d) => (anomalyMap.has(d.name) ? "#dc2626" : "#6b7280"))
    .attr("font-weight", (d) => (anomalyMap.has(d.name) ? "600" : "400"))
    .text((d) => `${d.margin}%`);

  svg.append("g").call(d3.axisLeft(y).tickSize(0)).select(".domain").remove();
}

// ── buildAnomalyMap ───────────────────────────────────────────
function buildAnomalyMap(anomalies) {
  const map = new Map();
  anomalies.profitOutliers.forEach((a) => {
    map.set(a.name, { severity: a.severity, zScore: a.zScore, direction: a.direction });
  });
  return map;
}

// ── renderRawAnomalies ────────────────────────────────────────
function renderRawAnomalies(anomalies) {
  const container = document.getElementById("alert-tab-raw");
  if (!container) return;

  const items = [];

  anomalies.profitOutliers.forEach((a) => {
    items.push({
      severity: a.severity,
      label: `Profit Margin Anomali: ${a.name}`,
      detail: `margin ${a.margin}%  |  Z-score ${a.zScore}  |  ${a.direction === "low" ? "jauh di bawah" : "jauh di atas"} rata-rata`,
    });
  });

  anomalies.momSpikes.forEach((a) => {
    items.push({
      severity: a.severity,
      label: `Revenue ${a.direction === "drop" ? "Turun" : "Naik"} Drastis: ${a.month}`,
      detail: `${a.changePct}% MoM  |  $${Number(a.current).toLocaleString()} vs $${Number(a.previous).toLocaleString()} bulan lalu`,
    });
  });

  // IQR outliers — sub-kategori dengan banyak transaksi nilai ekstrem
  const iqrSubcats = anomalies.iqrOutliers?.bySubcat || [];
  iqrSubcats.forEach((a) => {
    items.push({
      severity: a.severity,
      label: `Distribusi Tidak Normal: ${a.subcat}`,
      detail: `${a.count} transaksi outlier  |  rata-rata $${Number(a.avgSales).toLocaleString()}  |  nilai ${a.direction === "high" ? "sangat tinggi" : "sangat rendah"}`,
    });
  });

  if (items.length === 0) {
    container.innerHTML = '<p class="placeholder-text">Tidak ada anomali signifikan terdeteksi.</p>';
    return;
  }

  container.innerHTML = items
    .map(
      (item) => `
    <div class="alert-item">
      <div class="ai-dot ${item.severity}"></div>
      <div>
        <div class="ai-label">${item.label}</div>
        <div class="ai-detail">${item.detail}</div>
      </div>
    </div>`,
    )
    .join("");
}

// ── requestAlertNarration ─────────────────────────────────────
async function requestAlertNarration() {
  const btn = document.getElementById("btn-narrate");
  const output = document.getElementById("ai-narration-output");
  if (!btn || !output) return;

  btn.disabled = true;
  btn.textContent = "Memproses...";
  switchAlertTab("ai", document.querySelector(".alert-tab:last-child"));

  output.innerHTML = `<p class="loading-text"><span class="spinner-inline"></span>Mengirim data anomali ke AI...</p>`;

  try {
    const narration = await narrateAllAlerts(currentAnomalies);
    output.innerHTML = narration
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => `<div class="narration-line">${l}</div>`)
      .join("");
  } catch (err) {
    output.innerHTML = `<p style="color:#dc2626">Error: ${err.message}</p>`;
  } finally {
    btn.disabled = false;
    btn.textContent = "🤖 Narasi AI";
  }
}

// ── switchAlertTab ────────────────────────────────────────────
function switchAlertTab(tab, btnEl) {
  document.querySelectorAll(".alert-tab").forEach((b) => b.classList.remove("active"));
  document.querySelectorAll(".alert-tab-content").forEach((c) => (c.style.display = "none"));
  if (btnEl) btnEl.classList.add("active");
  const target = document.getElementById("alert-tab-" + tab);
  if (target) target.style.display = "block";
}

// ── requestInsight (dari P13, tetap ada) ─────────────────────
async function requestInsight() {
  const btn = document.getElementById("btn-insight");
  const output = document.getElementById("insight-output");
  const question = document.getElementById("custom-question");
  if (!btn || !output) return;

  btn.disabled = true;
  btn.textContent = "Memproses...";
  output.innerHTML = `<div class="insight-loading"><div class="spinner"></div><span>Mengirim data ke AI...</span></div>`;

  try {
    const result = await getInsight(summaryStats, question ? question.value.trim() : "");
    output.innerHTML = formatInsight(result);
  } catch (err) {
    output.innerHTML = `<div class="insight-error"><strong>Error:</strong> ${err.message}</div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = "Minta Insight →";
  }
}

function quickAsk(q) {
  const el = document.getElementById("custom-question");
  if (el) el.value = q;
  requestInsight();
}

// ── formatInsight — bersihkan markdown, render rapi ──────────
function formatInsight(text) {
  // 1. Bersihkan tanda markdown: **bold**, *italic*, ## heading, ---
  let t = text
    .replace(/\*\*\*(.+?)\*\*\*/g, "$1") // ***x*** -> x
    .replace(/\*\*(.+?)\*\*/g, "$1") // **x**   -> x
    .replace(/^#{1,3}\s*/gm, "") // ## x    -> x
    .replace(/^---+$/gm, "") // ---     -> hapus
    .replace(/`(.+?)`/g, "$1"); // `x`     -> x

  // 2. Render per baris
  const lines = t.split("\n");
  let html = "";

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) {
      html += '<div class="insight-gap"></div>';
      continue;
    }

    // Baris nomor "1. ..." "2. ..." — heading item
    if (/^\d+\.\s/.test(line)) {
      // Hapus prefix "Insight:" kalau ada
      const txt = line.replace(/^(\d+\.\s*)(insight\s*:\s*)?/i, "<b>$1</b> ");
      html += `<div class="insight-item">${txt}</div>`;
      continue;
    }

    // Bullet "* ..." atau "- ..."
    if (/^[*\-]\s/.test(line)) {
      const txt = line.replace(/^[*\-]\s+/, "");
      html += `<div class="insight-bullet">&#x2022;&nbsp; ${txt}</div>`;
      continue;
    }

    // Baris biasa
    html += `<div class="insight-line">${line}</div>`;
  }

  return html;
}

// ── Dispatch event setelah data siap (untuk category-table di HTML) ──
// Ditambahkan di dalam d3.dsv().then() — ini dipanggil setelah computeSummary
// Cara: kita override akhir fungsi load dengan event
// Event ini ditangkap oleh script inline di index.html
function dispatchDataReady(stats) {
  window.dispatchEvent(new CustomEvent("capstone-data-ready", { detail: stats }));
}

// ── renderScatterPlot (Sales vs Profit) ───────────────────────
function renderScatterPlot(data) {
  const margin = { top: 20, right: 20, bottom: 40, left: 60 };
  const w = 400 - margin.left - margin.right;
  const h = 250 - margin.top - margin.bottom;

  const byProduct = d3
    .rollups(
      data,
      (v) => ({ sales: d3.sum(v, (d) => d.sales), profit: d3.sum(v, (d) => d.profit) }),
      (d) => d.product,
    )
    .map(([p, v]) => ({ product: p, sales: v.sales, profit: v.profit }));

  d3.select("#chart-scatter").selectAll("*").remove();
  const svg = d3
    .select("#chart-scatter")
    .append("svg")
    .attr("viewBox", `0 0 ${w + margin.left + margin.right} ${h + margin.top + margin.bottom}`)
    .style("width", "100%")
    .style("height", "auto")
    .append("g")
    .attr("transform", `translate(${margin.left},${margin.top})`);

  const x = d3
    .scaleLinear()
    .domain([0, d3.max(byProduct, (d) => d.sales)])
    .range([0, w])
    .nice();
  const y = d3
    .scaleLinear()
    .domain(d3.extent(byProduct, (d) => d.profit))
    .range([h, 0])
    .nice();

  svg.append("line").attr("x1", 0).attr("x2", w).attr("y1", y(0)).attr("y2", y(0)).attr("stroke", "#94a3b8").attr("stroke-dasharray", "4,3");

  svg
    .selectAll(".dot")
    .data(byProduct)
    .enter()
    .append("circle")
    .attr("class", "scatter-dot")
    .attr("cx", (d) => x(d.sales))
    .attr("cy", (d) => y(d.profit))
    .attr("r", 5)
    .attr("fill", (d) => (d.profit < 0 ? "#dc2626" : d.sales > 5000 && d.profit < 1000 ? "#ea580c" : "#2563eb"))
    .attr("opacity", 0.7)
    .on("mouseover", function (e, d) {
      d3.select(this).attr("r", 8).attr("stroke", "#fff").attr("stroke-width", 2).attr("opacity", 1);
      const profColor = d.profit >= 0 ? "tt-green" : "tt-red";
      const marginPct = d.sales > 0 ? ((d.profit / d.sales) * 100).toFixed(1) : "0.0";
      gTooltip.style("opacity", 1).html(`
        <div class="tt-title">${d.product}</div>
        <div class="tt-row"><span class="tt-label">Sales</span><span class="tt-value tt-blue">$${(d.sales / 1000).toFixed(1)}K</span></div>
        <div class="tt-row"><span class="tt-label">Profit</span><span class="tt-value ${profColor}">$${(d.profit / 1000).toFixed(1)}K</span></div>
        <div class="tt-row"><span class="tt-label">Margin</span><span class="tt-value ${profColor}">${marginPct}%</span></div>
      `);
    })
    .on("mousemove", (e) => gTooltip.style("left", e.pageX + 15 + "px").style("top", e.pageY - 28 + "px"))
    .on("mouseout", function () {
      d3.select(this).attr("r", 5).attr("stroke", "none").attr("opacity", 0.7);
      gTooltip.style("opacity", 0);
    });

  svg.append("g").call(
    d3
      .axisLeft(y)
      .ticks(5)
      .tickFormat((d) => `$${(d / 1000).toFixed(0)}K`),
  );
  svg
    .append("g")
    .attr("transform", `translate(0,${h})`)
    .call(
      d3
        .axisBottom(x)
        .ticks(5)
        .tickFormat((d) => `$${(d / 1000).toFixed(0)}K`),
    );
}

// ── renderTrendChart (Sales & Profit by Month) ────────────────
function renderTrendChart(data) {
  const margin = { top: 20, right: 20, bottom: 40, left: 60 };
  const w = 400 - margin.left - margin.right;
  const h = 250 - margin.top - margin.bottom;

  const parseMonth = d3.timeParse("%Y-%m");
  const byMonth = d3
    .rollups(
      data,
      (v) => ({ sales: d3.sum(v, (d) => d.sales), profit: d3.sum(v, (d) => d.profit) }),
      (d) => (d.orderDate ? `${d.orderDate.getFullYear()}-${String(d.orderDate.getMonth() + 1).padStart(2, "0")}` : null),
    )
    .filter(([m]) => m)
    .map(([m, v]) => ({ date: parseMonth(m), sales: v.sales, profit: v.profit }))
    .sort((a, b) => a.date - b.date);

  d3.select("#chart-trend").selectAll("*").remove();
  const svg = d3
    .select("#chart-trend")
    .append("svg")
    .attr("viewBox", `0 0 ${w + margin.left + margin.right} ${h + margin.top + margin.bottom}`)
    .style("width", "100%")
    .style("height", "auto")
    .append("g")
    .attr("transform", `translate(${margin.left},${margin.top})`);

  const x = d3
    .scaleTime()
    .domain(d3.extent(byMonth, (d) => d.date))
    .range([0, w]);
  const y = d3
    .scaleLinear()
    .domain([
      Math.min(
        0,
        d3.min(byMonth, (d) => d.profit),
      ),
      d3.max(byMonth, (d) => d.sales),
    ])
    .range([h, 0])
    .nice();

  const lineSales = d3
    .line()
    .x((d) => x(d.date))
    .y((d) => y(d.sales))
    .curve(d3.curveMonotoneX);
  const lineProfit = d3
    .line()
    .x((d) => x(d.date))
    .y((d) => y(d.profit))
    .curve(d3.curveMonotoneX);

  svg.append("path").datum(byMonth).attr("fill", "none").attr("stroke", "#2563eb").attr("stroke-width", 2).attr("d", lineSales);
  svg.append("path").datum(byMonth).attr("fill", "none").attr("stroke", "#16a34a").attr("stroke-width", 2).attr("d", lineProfit);

  // Hover dots
  svg
    .selectAll(".trend-dot")
    .data(byMonth)
    .enter()
    .append("circle")
    .attr("cx", (d) => x(d.date))
    .attr("cy", (d) => y(d.sales))
    .attr("r", 6)
    .attr("opacity", 0)
    .attr("fill", "#2563eb")
    .attr("cursor", "pointer")
    .on("mouseover", function (e, d) {
      d3.select(this).attr("opacity", 1).attr("r", 8).attr("stroke", "#fff").attr("stroke-width", 2);
      const profColor = d.profit >= 0 ? "tt-green" : "tt-red";
      const margin = d.sales > 0 ? ((d.profit / d.sales) * 100).toFixed(1) : "0.0";
      gTooltip.style("opacity", 1).html(`
        <div class="tt-title">${d3.timeFormat("%B %Y")(d.date)}</div>
        <div class="tt-row"><span class="tt-label">Sales</span><span class="tt-value tt-blue">$${(d.sales / 1000).toFixed(1)}K</span></div>
        <div class="tt-row"><span class="tt-label">Profit</span><span class="tt-value ${profColor}">$${(d.profit / 1000).toFixed(1)}K</span></div>
        <div class="tt-row"><span class="tt-label">Margin</span><span class="tt-value ${profColor}">${margin}%</span></div>
      `);
    })
    .on("mousemove", (e) => gTooltip.style("left", e.pageX + 15 + "px").style("top", e.pageY - 28 + "px"))
    .on("mouseout", function () {
      d3.select(this).attr("opacity", 0).attr("r", 6).attr("stroke", "none");
      gTooltip.style("opacity", 0);
    });

  svg.append("line").attr("x1", 0).attr("x2", w).attr("y1", y(0)).attr("y2", y(0)).attr("stroke", "#94a3b8").attr("stroke-dasharray", "4,3");

  svg.append("g").call(
    d3
      .axisLeft(y)
      .ticks(5)
      .tickFormat((d) => `$${(d / 1000).toFixed(0)}K`),
  );
  svg
    .append("g")
    .attr("transform", `translate(0,${h})`)
    .call(d3.axisBottom(x).ticks(4).tickFormat(d3.timeFormat("%b '%y")));
}

// ── renderTopProductsChart (Top 10 by Profit) ─────────────────
function renderTopProductsChart(data) {
  const margin = { top: 20, right: 20, bottom: 40, left: 120 };
  const w = 400 - margin.left - margin.right;
  const h = 250 - margin.top - margin.bottom;

  let byProduct = d3
    .rollups(
      data,
      (v) => d3.sum(v, (d) => d.profit),
      (d) => d.product,
    )
    .map(([p, pr]) => ({ product: p, profit: pr, shortName: p.length > 15 ? p.substring(0, 14) + "..." : p }))
    .sort((a, b) => b.profit - a.profit)
    .slice(0, 10)
    .reverse();

  d3.select("#chart-top-products").selectAll("*").remove();
  const svg = d3
    .select("#chart-top-products")
    .append("svg")
    .attr("viewBox", `0 0 ${w + margin.left + margin.right} ${h + margin.top + margin.bottom}`)
    .style("width", "100%")
    .style("height", "auto")
    .append("g")
    .attr("transform", `translate(${margin.left},${margin.top})`);

  const x = d3
    .scaleLinear()
    .domain([0, d3.max(byProduct, (d) => d.profit)])
    .range([0, w]);
  const y = d3
    .scaleBand()
    .domain(byProduct.map((d) => d.shortName))
    .range([h, 0])
    .padding(0.2);

  // Warna top-product: gradient ungu berdasarkan rank (makin tinggi makin gelap)
  const purpleScale = d3
    .scaleSequential()
    .domain([0, byProduct.length - 1])
    .interpolator(d3.interpolate("#c084fc", "#581c87"));

  svg
    .selectAll(".bar")
    .data(byProduct)
    .enter()
    .append("rect")
    .attr("class", "chart-rect")
    .attr("x", 0)
    .attr("y", (d) => y(d.shortName))
    .attr("width", (d) => Math.max(0, x(d.profit)))
    .attr("height", y.bandwidth())
    .attr("fill", (d, i) => purpleScale(i))
    .attr("rx", 3)
    .on("mouseover", function (e, d) {
      d3.select(this).attr("stroke", "#fff").attr("stroke-width", 2).attr("filter", "brightness(1.2)");
      gTooltip.style("opacity", 1).html(`
        <div class="tt-title">${d.product}</div>
        <div class="tt-row"><span class="tt-label">Profit</span><span class="tt-value tt-purple">$${(d.profit / 1000).toFixed(1)}K</span></div>
      `);
    })
    .on("mousemove", (e) => gTooltip.style("left", e.pageX + 15 + "px").style("top", e.pageY - 28 + "px"))
    .on("mouseout", function () {
      d3.select(this).attr("stroke", "none").attr("filter", null);
      gTooltip.style("opacity", 0);
    });

  svg.append("g").call(d3.axisLeft(y).tickSize(0)).select(".domain").remove();
  svg
    .append("g")
    .attr("transform", `translate(0,${h})`)
    .call(
      d3
        .axisBottom(x)
        .ticks(3)
        .tickFormat((d) => `$${(d / 1000).toFixed(0)}K`),
    );
}
