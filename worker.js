/**
 * SUNHOT — Predict API (Cloudflare Worker, no KV, no quota limit)
 * Nguồn lịch sử: https://tx-sunhot.adamzeus28.workers.dev/history
 */

const CFG = {
  HISTORY_URL: "https://tx-sunhot.adamzeus28.workers.dev/history?limit=100",
  OWNER: "@cskhzeuss9",
  GAME: "SUNHOT",
};

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,OPTIONS",
  "Access-Control-Allow-Headers": "*",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};

const S = () =>
  (globalThis.__SUNHOT_PRED_WORKER ??= {
    histMap: new Map(), // phien -> { phien, phienStr, xuc_xac, tong, ket_qua, tai_xiu }
    latestRound: null,
    phienDangMo: null,
    giayConLai: 0,
    lastSync: 0,
    lastErr: null,
    pendingPred: null, // { phien, du_doan }
    checkedPhien: new Set(),
    logsDungSai: [], // [{ phien, du_doan, ket_qua, dung, trang_thai }]
    confCache: new Map(),
  });

/* ---------------------------- thuật toán 5 công thức ---------------------------- */
const strip = (s) =>
  String(s)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/gi, "d")
    .toUpperCase();

const toSide = (v) => {
  if (v == null) return null;
  if (typeof v === "number") return v >= 11 && v <= 18 ? "TÀI" : v >= 3 && v <= 10 ? "XỈU" : null;
  const s = strip(v);
  if (/\bTAI\b|^T$/.test(s)) return "TÀI";
  if (/\bXIU\b|^X$/.test(s)) return "XỈU";
  return null;
};

function randConf(phien, min, max) {
  const cache = S().confCache;
  const k = String(phien);
  if (!cache.has(k)) {
    const val = +(min + Math.random() * (max - min)).toFixed(1);
    cache.set(k, val);
  }
  return cache.get(k);
}

function parseRound(item) {
  if (!item || typeof item !== "object" || item.phien == null) return null;
  const phienStr = String(item.phien).trim();
  const phienNum = Number(phienStr);
  if (!Number.isFinite(phienNum)) return null;

  let dice = [];
  if (Array.isArray(item.xuc_xac) && item.xuc_xac.length >= 3) {
    dice = item.xuc_xac.slice(0, 3).map(Number);
  } else if (item.xuc_xac1 != null && item.xuc_xac2 != null && item.xuc_xac3 != null) {
    dice = [Number(item.xuc_xac1), Number(item.xuc_xac2), Number(item.xuc_xac3)];
  }
  if (dice.length < 3 || dice.some((n) => Number.isNaN(n))) return null;

  const tong =
    item.tong != null && !Number.isNaN(Number(item.tong))
      ? Number(item.tong)
      : dice[0] + dice[1] + dice[2];
  const ketQua = toSide(item.ket_qua) || toSide(item.tai_xiu) || (tong >= 11 ? "TÀI" : "XỈU");

  return {
    phien: phienNum,
    phienStr,
    xuc_xac: dice,
    tong,
    ket_qua: ketQua,
    tai_xiu: ketQua,
  };
}

function calcFiveFormulas(rawRound, cfg = CFG) {
  const s = S();
  const d = rawRound && typeof rawRound.data === "object" && rawRound.data ? rawRound.data : rawRound;
  const parsed = parseRound(d);
  if (!parsed) return null;

  const { phienStr, phien, xuc_xac: dice, tong, ket_qua: ketQua } = parsed;
  const firstDigit = Number(phienStr.slice(0, 1));
  const lastDigit = Number(phienStr.slice(-1));
  if (Number.isNaN(firstDigit) || Number.isNaN(lastDigit)) return null;

  const maxDice = Math.max(...dice);
  const minDice = Math.min(...dice);

  // CT1: số cuối phiên vừa mở + số đầu phiên vừa mở + xúc xắc lớn nhất -> chẵn XỈU, lẻ TÀI
  const sum1 = lastDigit + firstDigit + maxDice;
  const side1 = sum1 % 2 === 0 ? "XỈU" : "TÀI";

  // CT2: số cuối phiên vừa mở + số đầu phiên vừa mở + xúc xắc bé nhất -> chẵn XỈU, lẻ TÀI
  const sum2 = lastDigit + firstDigit + minDice;
  const side2 = sum2 % 2 === 0 ? "XỈU" : "TÀI";

  // CT3: số cuối phiên vừa mở + xúc xắc lớn nhất -> chẵn XỈU, lẻ TÀI
  const sum3 = lastDigit + maxDice;
  const side3 = sum3 % 2 === 0 ? "XỈU" : "TÀI";

  // CT4: số cuối phiên vừa mở + xúc xắc bé nhất -> chẵn XỈU, lẻ TÀI
  const sum4 = lastDigit + minDice;
  const side4 = sum4 % 2 === 0 ? "XỈU" : "TÀI";

  // CT5: theo logic calcSunwin (số cuối + max xúc xắc -> chẵn XỈU, lẻ TÀI; xét cùng chẵn/lẻ với tổng phiên)
  const formulaIsEven5 = sum3 % 2 === 0;
  const side5 = formulaIsEven5 ? "XỈU" : "TÀI";
  const tongIsEven = tong % 2 === 0;
  const sameParity5 = formulaIsEven5 === tongIsEven;

  const nextPhien = phien + 1;
  const conf5 = sameParity5 ? randConf(nextPhien, 70, 85) : randConf(nextPhien, 55, 69);

  const votes = [side1, side2, side3, side4, side5];
  const taiCount = votes.filter((v) => v === "TÀI").length;
  const xiuCount = votes.filter((v) => v === "XỈU").length;

  const duDoan = taiCount > xiuCount ? "TÀI" : xiuCount > taiCount ? "XỈU" : side5;
  const matchedVotes = duDoan === "TÀI" ? taiCount : xiuCount;
  const doTinCay = +Math.min(92, Math.max(52, conf5 + (matchedVotes - 3) * 3.5)).toFixed(1);

  return {
    owner: cfg.OWNER,
    game: cfg.GAME,
    ok: true,
    phien_vua_mo: phien,
    phien_tiep_theo: nextPhien,
    phien_dang_mo: s.phienDangMo || nextPhien,
    giay_con_lai: s.giayConLai,
    du_doan: duDoan,
    do_tin_cay: doTinCay,
    tong_phien_truoc: tong,
    ket_qua_phien_truoc: ketQua,
    cong_thuc: {
      ct1: { tong: sum1, ket_qua: side1, mo_ta: "cuoi + dau + max" },
      ct2: { tong: sum2, ket_qua: side2, mo_ta: "cuoi + dau + min" },
      ct3: { tong: sum3, ket_qua: side3, mo_ta: "cuoi + max" },
      ct4: { tong: sum4, ket_qua: side4, mo_ta: "cuoi + min" },
      ct5: { tong: sum3, ket_qua: side5, do_tin_cay: conf5, cung_chan_le: sameParity5, mo_ta: "calcSunwin" },
    },
    bieu_quyet: { tai: taiCount, xiu: xiuCount },
  };
}

function evaluateRound(s, parsed) {
  const k = String(parsed.phien);
  if (s.pendingPred && String(s.pendingPred.phien) === k && !s.checkedPhien.has(k)) {
    s.checkedPhien.add(k);
    const dung = s.pendingPred.du_doan === parsed.tai_xiu;
    s.logsDungSai.push({
      phien: parsed.phien,
      du_doan: s.pendingPred.du_doan,
      ket_qua: parsed.tai_xiu,
      dung,
      trang_thai: dung ? "✅" : "❌",
    });
    if (s.logsDungSai.length > 500) s.logsDungSai.shift();
    s.pendingPred = null;
  }
}

async function syncHistory(cfg) {
  const s = S();
  try {
    const res = await fetch(cfg.HISTORY_URL, {
      headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`history HTTP ${res.status}`);
    const json = await res.json();
    const arr = Array.isArray(json?.history) ? json.history : Array.isArray(json) ? json : [];

    if (json?.phien_dang_mo != null) s.phienDangMo = Number(json.phien_dang_mo);
    if (json?.giay_con_lai != null) s.giayConLai = Number(json.giay_con_lai);

    const parsedList = arr
      .map(parseRound)
      .filter(Boolean)
      .sort((a, b) => a.phien - b.phien);

    for (const r of parsedList) {
      const key = String(r.phien);
      if (!s.histMap.has(key)) {
        s.histMap.set(key, r);
        evaluateRound(s, r);
      }
    }

    if (s.histMap.size > 1500) {
      const keys = [...s.histMap.keys()].map(Number).sort((a, b) => a - b);
      for (const k of keys.slice(0, s.histMap.size - 1500)) s.histMap.delete(String(k));
    }

    if (parsedList.length) {
      s.latestRound = parsedList[parsedList.length - 1];
      const pred = calcFiveFormulas(s.latestRound, cfg);
      if (pred && (!s.pendingPred || Number(s.pendingPred.phien) !== Number(pred.phien_tiep_theo))) {
        s.pendingPred = { phien: pred.phien_tiep_theo, du_doan: pred.du_doan };
      }
    }

    s.lastSync = Date.now();
    s.lastErr = null;
  } catch (err) {
    s.lastErr = String(err?.message || err);
  }
}

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj, null, 2), { status, headers: CORS });

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      const pathname = url.pathname.replace(/\/+$/, "") || "/";

      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS });
      }

      const cfg = {
        HISTORY_URL: (env && env.HISTORY_URL) || CFG.HISTORY_URL,
        OWNER: (env && env.TX_OWNER) || CFG.OWNER,
        GAME: (env && env.TX_GAME) || CFG.GAME,
      };

      const s = S();
      if (Date.now() - s.lastSync > 1200 || !s.latestRound) {
        await syncHistory(cfg);
      }

      if (pathname === "/") {
        return json({
          owner: cfg.OWNER,
          game: cfg.GAME,
          ok: true,
          storage: "RAM isolate (no KV)",
          endpoints: ["/predict", "/history", "/thongkedungsai"],
        });
      }

      if (pathname === "/predict") {
        const p = calcFiveFormulas(s.latestRound, cfg);
        if (!p) {
          return json(
            {
              owner: cfg.OWNER,
              game: cfg.GAME,
              ok: false,
              error: s.lastErr || "chưa có dữ liệu phiên để tính dự đoán",
            },
            503
          );
        }
        return json(p);
      }

      if (pathname === "/history") {
        const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit") || 30)));
        const list = [...s.histMap.values()]
          .sort((a, b) => b.phien - a.phien)
          .slice(0, limit);
        return json({
          owner: cfg.OWNER,
          game: cfg.GAME,
          ok: true,
          storage: "RAM isolate (no KV)",
          phien_dang_mo: s.phienDangMo,
          giay_con_lai: s.giayConLai,
          tong_ky: list.length,
          history: list,
        });
      }

      if (pathname === "/thongkedungsai") {
        const win = s.logsDungSai.filter((x) => x.dung).length;
        const loss = s.logsDungSai.filter((x) => !x.dung).length;
        return json({
          owner: cfg.OWNER,
          game: cfg.GAME,
          ok: true,
          win,
          loss,
          data: s.logsDungSai.map((item, idx) => ({
            "#": idx + 1,
            phien: item.phien,
            du_doan: item.du_doan,
            ket_qua: item.ket_qua,
            trang_thai: item.trang_thai,
          })),
        });
      }

      return json({ owner: cfg.OWNER, game: cfg.GAME, ok: false, error: "not found" }, 404);
    } catch (err) {
      return json(
        { owner: CFG.OWNER, game: CFG.GAME, ok: false, error: String(err?.message || err) },
        500
      );
    }
  },
};
