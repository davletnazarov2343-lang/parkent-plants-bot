// ═══════════════════════════════════════════════════════
//  Parkent Plants — Bitrix24 SMS provayder handler
//   • Bitrix kartochkadan SMS: Bitrix tokeni portalning o'zida tekshiriladi -> Telerivet -> 2020
//   • Ichki so'rov (ERP bazasi): baza so'rovni imzolaydi, imzoni shu bazaning o'zi tekshirib beradi.
//     Shuning uchun bu yerda ham, Vercel sozlamalarida ham maxfiy kalit saqlanmaydi.
//  Shu ikkisidan boshqa hech kim SMS yubora olmaydi.
// ═══════════════════════════════════════════════════════
const SENDER_CODE = "parkent_telerivet";
const SENDER_NAME = "Parkent SMS";
const HANDLER_URL = "https://parkent-plants-bot-r7s5.vercel.app/api/bitrix-sms";
// Manzil so'rovdan olinmaydi: begona "portal" o'zini Bitrix qilib ko'rsata olmasin.
const PORTAL_REST = "https://norchontol.bitrix24.kz/rest/";
const TELERIVET = "https://api.telerivet.com/v1/projects/";
const TIMEOUT_MS = 8000;
// Ochiq (publishable) kalit: brauzerga chiqadigan tur, maxfiy emas. Funksiya faqat "imzo to'g'rimi" deb javob beradi.
const IMZO_URL = "https://kjoauknrjdaykimudanz.supabase.co/rest/v1/rpc/sms_imzo_tekshir";
const IMZO_KEY = "sb_publishable_-B8fv2ixHxoTPYQeOeSifw_y3DMa3N7";

// Bitrix "auth[access_token]=..." yuboradi; ba'zan u obyekt bo'lib, ba'zan yassi kalit bo'lib keladi.
function bitrixToken(b) {
  return (b.auth && b.auth.access_token) || b["auth[access_token]"] || b.AUTH_ID || null;
}

async function bitrix(token, method, params) {
  const body = new URLSearchParams(params);
  body.append("auth", token);
  const r = await fetch(PORTAL_REST + method + ".json", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return r.json().catch(() => ({}));
}

async function tokenTogri(token) {
  if (!token || typeof token !== "string") return false;
  const r = await bitrix(token, "app.info", {});
  return Boolean(r && r.result && !r.error);
}

async function imzoTogri(vaqt, yuk, imzo) {
  if (!/^\d{10}$/.test(vaqt) || !/^[0-9a-f]{64}$/.test(imzo) || typeof yuk !== "string") return false;
  const r = await fetch(IMZO_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: IMZO_KEY },
    body: JSON.stringify({ p_vaqt: Number(vaqt), p_yuk: yuk, p_imzo: imzo }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return r.ok && (await r.json().catch(() => false)) === true;
}

function normPhone(p) {
  const s = String(p || "").replace(/[^\d+]/g, "");
  if (s.startsWith("+")) return s;
  if (s.length === 9) return "+998" + s;
  return "+" + s;
}

async function telerivet(path, options = {}) {
  const auth = "Basic " + Buffer.from(process.env.TELERIVET_API_KEY + ":").toString("base64");
  const r = await fetch(TELERIVET + process.env.TELERIVET_PROJECT_ID + path, {
    ...options,
    headers: { "Content-Type": "application/json", Authorization: auth },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error("telerivet " + r.status + ": " + ((j.error && j.error.message) || ""));
    e.rad = true; // aniq rad javobi: SMS ketmagan, qayta urinish xavfsiz (timeout'da esa noaniq)
    throw e;
  }
  return j;
}

function sendSms(to, text) {
  return telerivet("/messages/send", {
    method: "POST",
    body: JSON.stringify({ to_number: to, content: text, phone_id: process.env.TELERIVET_PHONE_ID }),
  });
}

const KETDI = ["queued", "processing", "sent", "delivered"];

// Nazorat: ketmagan SMS'lar, operatorning "hisobni to'ldiring" xabarlari, telefon oxirgi marta qachon ulangani.
async function holat(sinceSec) {
  const q = (o) => "/messages?" + new URLSearchParams({ "time_created[min]": String(sinceSec), page_size: "100", ...o });
  const [failed, incoming, phone] = await Promise.all([
    telerivet(q({ direction: "outgoing", status: "failed" })),
    telerivet(q({ direction: "incoming" })),
    telerivet("/phones/" + process.env.TELERIVET_PHONE_ID),
  ]);
  return {
    ok: true,
    ketmagan: (failed.data || []).map((m) => ({ id: m.id, raqam: m.to_number, vaqt: m.time_created, sabab: m.error_message || null })),
    operator: (incoming.data || [])
      .filter((m) => /uztelecom/i.test(m.from_number || "") && /yetarli emas|o.chib qolish/i.test(m.content || ""))
      .map((m) => ({ id: m.id, matn: String(m.content).slice(0, 200) })),
    telefon_ulangan: phone.last_active_time || null,
  };
}

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.send("Parkent Bitrix SMS handler 🌿");
  try {
    let b = req.body || {};
    if (typeof b === "string") {
      try { b = Object.fromEntries(new URLSearchParams(b)); } catch (e) { b = {}; }
    }

    // 1) Ichki so'rov (ERP bazasidan)
    const imzo = req.headers && req.headers["x-sms-imzo"];
    if (imzo) {
      if (!(await imzoTogri(String(req.headers["x-sms-vaqt"] || ""), b.yuk, String(imzo)))) {
        return res.status(403).json({ ok: false, qayta: true });
      }
      const y = JSON.parse(b.yuk);
      if (y.action === "holat") return res.json(await holat(Number(y.since)));
      if (!y.message_to || !y.message_body) return res.status(400).json({ ok: false });
      const tr = await sendSms(normPhone(y.message_to), y.message_body);
      return res.json({ ok: KETDI.includes(tr.status), id: tr.id || null, status: tr.status || null });
    }

    // 2) Bitrix: token portalda tekshirilmaguncha hech narsa qilinmaydi
    const token = bitrixToken(b);
    if (!(await tokenTogri(token))) {
      console.warn("bitrix-sms: rad etildi, token", token ? "yaroqsiz" : "yo'q");
      return res.status(403).json({ ok: false });
    }

    if (b.message_to && b.message_body) {
      const tr = await sendSms(normPhone(b.message_to), b.message_body).catch((e) => {
        console.error("telerivet xatosi:", e.message);
        return null;
      });
      // "delivered" deb yozilmaydi: navbatga tushgani yetib borgani emas. Rad etilsagina Bitrix'ga aytiladi.
      if (!(tr && KETDI.includes(tr.status)) && b.message_id) {
        await bitrix(token, "messageservice.message.status.update", {
          CODE: SENDER_CODE, MESSAGE_ID: b.message_id, STATUS: "undelivered",
        }).catch(() => {});
      }
      return res.json({ result: true });
    }

    // 3) O'rnatish -> sender'ni ro'yxatga olish
    const r = await bitrix(token, "messageservice.sender.add", {
      CODE: SENDER_CODE, TYPE: "SMS", HANDLER: HANDLER_URL, NAME: SENDER_NAME,
    }).catch((e) => ({ error: String(e) }));
    console.log("sender.add:", r.error || "ok");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.send(
      `<!DOCTYPE html><html><head><meta charset="utf-8">` +
      `<script src="//api.bitrix24.com/api/v1/"></script></head>` +
      `<body><script>try{BX24.init(function(){BX24.installFinish();});}catch(e){}</script>` +
      `Parkent SMS o'rnatildi ✅</body></html>`
    );
  } catch (e) {
    console.error("bitrix-sms error:", e.message);
    return res.status(502).json({ ok: false, qayta: e.rad === true });
  }
};
