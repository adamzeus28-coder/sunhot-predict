const DEFAULT_HISTORY_URL = "https://tx-sunhot.adamzeus28.workers.dev/history?limit=100";
const KV_KEY = "SUNHOT_TX_PRED_STATE_V1";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,OPTIONS",
  "Access-Control-Allow-Headers": "*",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};

const M = (globalThis.__SUNHOT_PRED_MEM ??= {
  loaded: false,
  lastKvWrite: 0,
  lastSig: "",
  rounds: new Map(), // phienStr -> { phien, xuc_xac, tong, ket_qua, tai_xiu }
  phienHienTai: null,
  predMap: new Map(), // phienStr -> { phien, du_doan, trang_thai }
  confCache: new Map(),
});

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
  const k = String(phien);
  if (!M.confCache.has(k)) {
    const val = +(min + Math.random() * (max - min)).toFixed(1);
    M.confCache.set(k, val);
  }
  return M.confCache.get(k);
}

async function loadKV(env) {
  if (M.loaded) return;
  M.loaded = true;
  if (!env?.KV) return;
  try {
    const raw = await env.KV.get(KV_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    if (Array.isArray(data.rounds)) {
      for (const r of data.rounds) {
        if (r && r.phien != null) M.rounds.set(String(r.phien), r);
      }
    }
    if (Array.isArray(data.preds)) {
      for (const p of data.preds) {
        if (p && p.phien != null) M.predMap.set(String(p.phien), p);
      }
    }
    if (data.phienHienTai != null) M.phienHienTai = data.phienHienTai;
  } catch {}
}

async function saveKV(env, ctx, sig) {
  if (!env?.KV) return;
  const now = Date.now();
  // Chỉ ghi KV khi có dữ liệu mới và cách lần ghi trước ít nhất 10s để tiết kiệm quota
  if (sig === M.lastSig || now - M.lastKvWrite < 10000) return;
  M.lastSig = sig;
  M.lastKvWrite = now;

  const payload = JSON.stringify({
    phienHienTai: M.phienHienTai,
    rounds: [...M.rounds.values()].slice(-200),
    preds: [...M.predMap.values()].slice(-200),
  });

  const task = env.KV.put(KV_KEY, payload).catch(() => {});
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(task);
  else await task;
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
    xuc_xac: [dice[0], dice[1], dice[2]],
    tong,
    ket_qua: ketQua,
    tai_xiu: ketQua,
  };
}

function predictFromRound(round) {
  const { phienStr, phien, xuc_xac: dice, tong } = round;
  const firstDigit = Number(phienStr.slice(0, 1));
  const lastDigit = Number(phienStr.slice(-1));
  const maxDice = Math.max(...dice);
  const minDice = Math.min(...dice);

  // CT1: số cuối + số đầu + max xúc xắc -> chẵn XỈU, lẻ TÀI
  const side1 = (lastDigit + firstDigit + maxDice) % 2 === 0 ? "XỈU" : "TÀI";
  // CT2: số cuối + số đầu + min xúc xắc -> chẵn XỈU, lẻ TÀI
  const side2 = (lastDigit + firstDigit + minDice) % 2 === 0 ? "XỈU" : "TÀI";
  // CT3: số cuối + max xúc xắc -> chẵn XỈU, lẻ TÀI
  const sum3 = lastDigit + maxDice;
  const side3 = sum3 % 2 === 0 ? "XỈU" : "TÀI";
  // CT4: số cuối + min xúc xắc -> chẵn XỈU, lẻ TÀI
  const side4 = (lastDigit + minDice) % 2 === 0 ? "XỈU" : "TÀI";
  // CT5: calcSunwin (số cuối + max xúc xắc -> chẵn XỈU, lẻ TÀI; xét cùng chẵn/lẻ với tổng phiên)
  const formulaIsEven5 = sum3 % 2 === 0;
  const side5 = formulaIsEven5 ? "XỈU" : "TÀI";
  const sameParity5 = formulaIsEven5 === (tong % 2 === 0);

  const nextPhien = phien + 1;
  const conf5 = sameParity5 ? randConf(nextPhien, 70, 85) : randConf(nextPhien, 55, 69);

  const votes = [side1, side2, side3, side4, side5];
  const taiVotes = votes.filter((v) => v === "TÀI").length;
  const xiuVotes = votes.filter((v) => v === "XỈU").length;
  const duDoan = taiVotes > xiuVotes ? "TÀI" : xiuVotes > taiVotes ? "XỈU" : side5;
  const matched = duDoan === "TÀI" ? taiVotes : xiuVotes;
  const doTinCay = +Math.min(92, Math.max(52, conf5 + (matched - 3) * 3.5)).toFixed(1);

  return {
    phien_tiep_theo: nextPhien,
    du_doan: duDoan,
    do_tin_cay: `${doTinCay}%`,
  };
}

function reconcile() {
  for (const [phienKey, pItem] of M.predMap.entries()) {
    const actual = M.rounds.get(phienKey);
    if (actual && actual.tai_xiu) {
      pItem.trang_thai = pItem.du_doan === actual.tai_xiu ? "✅" : "❌";
    } else {
      pItem.trang_thai = "⏳";
    }
  }
}

async function syncAndPredict(env, ctx) {
  await loadKV(env);
  const url = (env && env.HISTORY_URL) || DEFAULT_HISTORY_URL;

  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`history HTTP ${res.status}`);
  const data = await res.json();

  const list = Array.isArray(data?.history) ? data.history : Array.isArray(data) ? data : [];
  const parsed = list.map(parseRound).filter(Boolean).sort((a, b) => a.phien - b.phien);

  for (const r of parsed) {
    M.rounds.set(r.phienStr, r);
  }

  const sortedRounds = [...M.rounds.values()].sort((a, b) => a.phien - b.phien);
  const prevRound = sortedRounds.length ? sortedRounds[sortedRounds.length - 1] : null;
  if (!prevRound) return null;

  const pred = predictFromRound(prevRound);
  const phienHienTai =
    data?.phien_dang_mo != null && Number.isFinite(Number(data.phien_dang_mo))
      ? Number(data.phien_dang_mo)
      : pred.phien_tiep_theo;
  M.phienHienTai = phienHienTai;

  const targetKey = String(phienHienTai);
  if (!M.predMap.has(targetKey)) {
    M.predMap.set(targetKey, {
      phien: phienHienTai,
      du_doan: pred.du_doan,
      trang_thai: "⏳",
    });
  } else if (M.predMap.get(targetKey).trang_thai === "⏳") {
    M.predMap.get(targetKey).du_doan = pred.du_doan;
  }

  reconcile();

  const predsSorted = [...M.predMap.values()].sort((a, b) => Number(b.phien) - Number(a.phien)).slice(0, 50);
  const dung = predsSorted.filter((x) => x.trang_thai === "✅").length;
  const sai = predsSorted.filter((x) => x.trang_thai === "❌").length;

  const sig = `${prevRound.phien}:${pred.du_doan}:${dung}:${sai}`;
  await saveKV(env, ctx, sig);

  return {
    id: "@cskhzeuss9",
    game: "sunhot",
    mode: "taixiu",
    phien_truoc: prevRound.phien,
    xuc_xac: prevRound.xuc_xac,
    tong: prevRound.tong,
    ket_qua: prevRound.ket_qua,
    phien_hien_tai: phienHienTai,
    du_doan: pred.du_doan,
    do_tin_cay: pred.do_tin_cay,
    thong_ke: {
      tong_so_phien_da_luu: M.rounds.size,
      dung,
      sai,
      lich_su_du_doan: predsSorted.map((item) => ({
        phien: item.phien,
        du_doan: item.du_doan,
        trang_thai: item.trang_thai,
      })),
    },
  };
}

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj, null, 2), { status, headers: CORS });

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS });
    }
    try {
      const result = await syncAndPredict(env, ctx);
      if (!result) {
        return json(
          {
            id: "@cskhzeuss9",
            game: "sunhot",
            mode: "taixiu",
            ok: false,
            error: "chưa có dữ liệu lịch sử",
          },
          503
        );
      }
      return json(result, 200);
    } catch (err) {
      return json(
        {
          id: "@cskhzeuss9",
          game: "sunhot",
          mode: "taixiu",
          ok: false,
          error: String(err?.message || err),
        },
        500
      );
    }
  },
};
