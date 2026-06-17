// aiInsight.js
// Modul untuk komunikasi dengan LLM (Ollama atau Groq)
// Pastikan config.js sudah di-load sebelum file ini

// ── [1] CACHING LAYER ─────────────────────────────────────────
// Cache in-memory (hilang saat tab ditutup) + localStorage (persisten 1 jam)
// Mencegah panggilan API berulang untuk pertanyaan yang sama

const _aiCache = new Map(); // cache in-memory sesi ini
const CACHE_TTL = 60 * 60 * 1000; // TTL: 1 jam (ms)

/** Buat cache key sederhana dari string prompt */
function _cacheKey(prompt) {
  // Ambil 80 karakter pertama setelah normalisasi spasi — cukup unik untuk pertanyaan user
  const normalized = prompt.trim().replace(/\s+/g, " ");
  let hash = 5381;
  for (let i = 0; i < normalized.length; i++) {
    hash = (hash * 33) ^ normalized.charCodeAt(i);
  }
  return `v2_${normalized.length}_${hash >>> 0}`;
}

/** Baca cache: cek memory dulu, lalu localStorage */
function _cacheGet(key) {
  // 1. Cek in-memory
  const mem = _aiCache.get(key);
  if (mem) {
    if (Date.now() - mem.ts < CACHE_TTL) {
      console.info("[Cache] HIT (memory):", key.slice(0, 40) + "...");
      return mem.val;
    }
    _aiCache.delete(key);
  }

  // 2. Cek localStorage
  try {
    const lsKey = "aic_" + key.slice(0, 60);
    const raw = localStorage.getItem(lsKey);
    if (raw) {
      const entry = JSON.parse(raw);
      if (Date.now() - entry.ts < CACHE_TTL) {
        // Masukkan ke memory juga supaya lebih cepat berikutnya
        _aiCache.set(key, { val: entry.val, ts: entry.ts });
        console.info("[Cache] HIT (localStorage):", key.slice(0, 40) + "...");
        return entry.val;
      }
      localStorage.removeItem(lsKey);
    }
  } catch (_) {
    /* localStorage tidak tersedia */
  }

  return null;
}

/** Simpan ke cache memory + localStorage */
function _cacheSet(key, val) {
  const entry = { val, ts: Date.now() };
  _aiCache.set(key, entry);
  try {
    localStorage.setItem("aic_" + key.slice(0, 60), JSON.stringify(entry));
  } catch (_) {
    /* localStorage penuh atau tidak tersedia */
  }
}

// ── [2] DEBOUNCING GUARD ──────────────────────────────────────
// Flag global untuk mencegah panggilan ganda saat request sedang berjalan.
// Berfungsi sebagai pelapis kedua setelah btn.disabled = true.
const _isLoading = {
  insight: false,
  narration: false,
  story: false,
};

// ── Build prompt dari ringkasan data ─────────────────────────
// Fungsi ini mengubah objek summaryStats menjadi teks yang
// bisa dipahami LLM sebagai konteks bisnis
function buildPrompt(stats, focusQuestion = "") {
  const catLines = stats.categories.map((c) => `  - ${c.category}: Sales $${(c.sales / 1000).toFixed(1)}K, Profit $${(c.profit / 1000).toFixed(1)}K, Margin ${c.margin}%`).join("\n");

  const regionLines = stats.regions.map((r) => {
    const margin = r.margin ?? (r.sales > 0 ? ((r.profit / r.sales) * 100).toFixed(1) : "0.0");
    return `  - ${r.region}: Sales $${(r.sales / 1000).toFixed(1)}K, Profit $${(r.profit / 1000).toFixed(1)}K, Margin ${margin}%`;
  }).join("\n");

  const context = `
Berikut adalah ringkasan data penjualan:

KESELURUHAN:
  - Total Sales  : $${stats.totalSales / 1}
  - Total Profit : $${stats.totalProfit / 1}
  - Profit Margin: ${stats.overallMargin}%
  - Total Orders : ${stats.totalOrders}

PERFORMA PER KATEGORI (diurutkan dari margin tertinggi):
${catLines}

REVENUE PER REGION (diurutkan dari tertinggi):
${regionLines}

Kategori terbaik (margin): ${stats.bestCategory.category} (${stats.bestCategory.margin}%)
Kategori terburuk (margin): ${stats.worstCategory.category} (${stats.worstCategory.margin}%)
`;

  const question = focusQuestion || "Berikan insight bisnis yang paling penting dari data ini dalam 3 poin singkat. " + "Sertakan rekomendasi konkret untuk tiap poin. Gunakan Bahasa Indonesia.";

  return context + "\n---\nPertanyaan: " + question + "\n\nJawab hanya sesuai fokus pertanyaan di atas. Jangan mengulang insight umum jika pertanyaan meminta kategori, region, atau rekomendasi spesifik.";
}

// ── Panggil LLM dan dapatkan insight (dengan caching) ─────────
async function getInsight(stats, focusQuestion = "") {
  const prompt = buildPrompt(stats, focusQuestion);
  const cKey = _cacheKey(prompt);

  // Cek cache terlebih dahulu
  const cached = _cacheGet(cKey);
  if (cached) return cached;

  // Panggil API
  const result = CONFIG.AI_PROVIDER === "ollama" ? await callOllama(prompt) : await callGroq(prompt);

  // Simpan ke cache
  _cacheSet(cKey, result);
  return result;
}

// ── Implementasi Ollama ───────────────────────────────────────
// AUDIT: Tidak ada setInterval atau loop di sini.
// Fungsi ini hanya dipanggil sekali per aksi pengguna.
async function callOllama(prompt) {
  const res = await fetch(CONFIG.OLLAMA_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: CONFIG.OLLAMA_MODEL,
      prompt: prompt,
      stream: false, // false = tunggu respons penuh, bukan streaming
      options: {
        temperature: 0.3, // rendah = lebih konsisten, kurang kreatif
        num_predict: 800, // max token output
      },
    }),
  });

  if (!res.ok) {
    throw new Error(`Ollama error: ${res.status} ${res.statusText}`);
  }
  const data = await res.json();
  return data.response; // Ollama mengembalikan di field 'response'
}

// ── Implementasi Groq ─────────────────────────────────────────
// AUDIT baris 79: hanya fetch() biasa — TIDAK ada setInterval atau loop.
async function callGroq(prompt) {
  const res = await fetch(CONFIG.GROQ_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${CONFIG.GROQ_API_KEY}`,
    },
    body: JSON.stringify({
      model: CONFIG.GROQ_MODEL,
      messages: [
        {
          role: "system",
          content: "Kamu adalah analis bisnis yang memberi insight singkat, " + "praktis, dan langsung ke poin. Gunakan Bahasa Indonesia.",
        },
        {
          role: "user",
          content: prompt,
        },
      ],
      max_tokens: 500,
      temperature: 0.3,
    }),
  });

  if (!res.ok) {
    const err = await res.json();
    throw new Error(`Groq error: ${err.error?.message || res.status}`);
  }
  const data = await res.json();
  return data.choices[0].message.content;
  // Groq (OpenAI-compatible) mengembalikan di choices[0].message.content
}

// ── Fungsi baru: narrateAlert() ───────────────────────────────
// Berbeda dari getInsight() yang umum, narrateAlert() fokus
// pada satu anomali spesifik dan menghasilkan alert singkat
async function narrateAlert(anomaly) {
  const prompt = buildAlertPrompt(anomaly);
  const cKey = _cacheKey(prompt);

  const cached = _cacheGet(cKey);
  if (cached) return cached;

  const result = CONFIG.AI_PROVIDER === "ollama" ? await callOllama(prompt) : await callGroq(prompt);

  _cacheSet(cKey, result);
  return result;
}

// ── Build prompt untuk satu anomali ──────────────────────────
function buildAlertPrompt(anomaly) {
  let context = "";

  if (anomaly.type === "profit_outlier") {
    context = `
Sub-kategori produk "${anomaly.name}" memiliki profit margin ${anomaly.margin}%
yang sangat ${anomaly.direction === "low" ? "rendah" : "tinggi"} dibanding rata-rata
(Z-score: ${anomaly.zScore}, severity: ${anomaly.severity}).
Total profit untuk sub-kategori ini: $${anomaly.profit}.`;
  } else if (anomaly.type === "mom_spike") {
    context = `
Revenue bulan ${anomaly.month} mengalami ${anomaly.direction === "drop" ? "penurunan" : "kenaikan"}
sebesar ${Math.abs(anomaly.changePct)}% dibanding bulan sebelumnya (${anomaly.prevMonth}).
Revenue bulan ini: $${Number(anomaly.current).toLocaleString()},
bulan lalu: $${Number(anomaly.previous).toLocaleString()}.
Severity: ${anomaly.severity}.`;
  } else if (anomaly.type === "iqr_outlier") {
    context = `
Sub-kategori "${anomaly.subcat}" memiliki ${anomaly.count} transaksi yang bernilai
sangat ${anomaly.direction === "high" ? "tinggi" : "rendah"} secara statistik (outlier IQR).
Rata-rata nilai transaksi outlier: $${anomaly.avgSales.toLocaleString()}.`;
  }

  return `Kamu adalah analis data bisnis. Berikan ALERT singkat (maksimal 2 kalimat) 
dalam Bahasa Indonesia tentang anomali berikut di data penjualan:
${context}

Format alert: mulai dengan angka kunci yang mengejutkan, jelaskan implikasinya,
dan sertakan satu rekomendasi tindakan konkret.
Jangan gunakan kata "Alert:" di awal. Langsung ke poin.`;
}

// ── Narasi batch: generate alert untuk semua anomali sekaligus ─
// Lebih efisien: satu panggilan LLM untuk semua anomali,
// bukan satu panggilan per anomali
async function narrateAllAlerts(anomalies) {
  // Guard debouncing: cegah panggilan ganda
  if (_isLoading.narration) {
    console.warn("[Debounce] narrateAllAlerts sedang berjalan, panggilan diabaikan.");
    return null;
  }
  _isLoading.narration = true;

  try {
    // Kumpulkan semua anomali jadi satu konteks
    const allItems = [...anomalies.profitOutliers, ...anomalies.momSpikes.slice(0, 3)];

    if (allItems.length === 0) return "Tidak ada anomali signifikan terdeteksi.";

    const itemLines = allItems
      .map((a, i) => {
        if (a.type === "profit_outlier") return `${i + 1}. [${a.severity.toUpperCase()}] Sub-kategori ${a.name}: margin ${a.margin}% (Z=${a.zScore})`;
        if (a.type === "mom_spike") return `${i + 1}. [${a.severity.toUpperCase()}] Revenue ${a.month}: ${a.changePct}% MoM`;
        return `${i + 1}. [INFO] IQR outlier di ${a.subcat} (${a.count} transaksi)`;
      })
      .join("\n");

    const prompt = `Kamu adalah analis data bisnis yang memberi alert singkat dan actionable.
  Berikut adalah daftar anomali yang terdeteksi di data penjualan:

${itemLines}

Untuk setiap anomali, tulis satu kalimat alert dalam Bahasa Indonesia.
Format untuk setiap baris: "• [nama/bulan]: [fakta mengejutkan] — [rekomendasi 1 kata kerja]"
Urutkan dari yang paling kritis. Jangan preamble, langsung list.`;

    // Cek cache
    const cKey = _cacheKey(prompt);
    const cached = _cacheGet(cKey);
    if (cached) return cached;

    // Panggil API
    const result = CONFIG.AI_PROVIDER === "ollama" ? await callOllama(prompt) : await callGroq(prompt);

    _cacheSet(cKey, result);
    return result;
  } finally {
    // Selalu reset flag, bahkan jika error
    _isLoading.narration = false;
  }
}
