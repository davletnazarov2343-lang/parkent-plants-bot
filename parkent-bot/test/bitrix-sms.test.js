// node --test parkent-bot/test/  — tarmoqqa chiqmaydi, fetch soxtalashtirilgan
const test = require("node:test");
const assert = require("node:assert");

const YAXSHI = "a".repeat(64);
Object.assign(process.env, { TELERIVET_API_KEY: "t", TELERIVET_PROJECT_ID: "PJ", TELERIVET_PHONE_ID: "PN" });
const handler = require("../api/bitrix-sms.js");

let calls, trStatus;
global.fetch = async (url, o = {}) => {
  calls.push({ url: String(url), body: String(o.body || "") });
  if (trStatus === "osilib" && String(url).includes("/messages/send")) throw new Error("timeout");
  const j = (x, ok = true) => ({ ok, status: ok ? 200 : 402, json: async () => x });
  if (String(url).includes("sms_imzo_tekshir")) return j(JSON.parse(o.body).p_imzo === YAXSHI);
  if (String(url).includes("app.info")) return j(String(o.body).includes("auth=yaxshi") ? { result: { ID: 1 } } : { error: "NO_AUTH_FOUND" });
  if (String(url).includes("/messages/send")) return trStatus === "xato" ? j({ error: { message: "limit" } }, false) : j({ id: "SM1", status: trStatus });
  if (String(url).includes("direction=outgoing")) return j({ data: [{ id: "F1", to_number: "+998900000001", time_created: 5, error_message: "generic failure" }] });
  if (String(url).includes("direction=incoming")) return j({ data: [
    { id: "I1", from_number: "UZTELECOM", content: "oylik to'lov uchun mablag'ingiz yetarli emas" },
    { id: "I2", from_number: "UZTELECOM", content: "Hisobingiz to'ldirildi" },
    { id: "I3", from_number: "+998900000002", content: "yetarli emas" }] });
  if (String(url).includes("/phones/")) return j({ last_active_time: 123 });
  return j({ result: true });
};
async function run(body, headers = {}) {
  calls = [];
  const res = { code: 200, status(c) { this.code = c; return this; }, json(x) { this.out = x; return this; }, send(x) { this.out = x; return this; }, setHeader() {} };
  await handler({ method: "POST", body, headers }, res);
  return { ...res, sms: calls.filter((c) => c.url.includes("/messages/send")), status: calls.filter((c) => c.url.includes("status.update")) };
}
const ichki = (y, imzo = YAXSHI, vaqt = "1797900000") => run({ yuk: JSON.stringify(y) }, { "x-sms-imzo": imzo, "x-sms-vaqt": vaqt });
const SMS = { message_to: "900000003", message_body: "salom", message_id: "7" };
test.beforeEach(() => { trStatus = "queued"; });

test("kalitsiz va tokensiz so'rov SMS yubormaydi", async () => {
  const r = await run(SMS); assert.equal(r.code, 403); assert.equal(r.sms.length, 0);
});
test("soxta token va begona portal o'tmaydi", async () => {
  const r = await run({ ...SMS, auth: { access_token: "soxta", client_endpoint: "https://evil.example/rest/" } });
  assert.equal(r.code, 403); assert.equal(r.sms.length, 0);
  assert.ok(calls.every((c) => !c.url.includes("evil")));
});
test("noto'g'ri imzo, buzuq shakl yoki vaqtsiz so'rov o'tmaydi", async () => {
  for (const r of [await ichki(SMS, "b".repeat(64)), await ichki(SMS, "qisqa"), await ichki(SMS, YAXSHI, "")]) {
    assert.equal(r.code, 403); assert.equal(r.sms.length, 0);
  }
});
test("Bitrix SMS'i ketadi: yassi kalit, obyekt va matn ko'rinishida", async () => {
  for (const b of [{ ...SMS, "auth[access_token]": "yaxshi" }, { ...SMS, auth: { access_token: "yaxshi" } },
    new URLSearchParams({ ...SMS, "auth[access_token]": "yaxshi" }).toString()]) {
    const r = await run(b);
    assert.equal(r.code, 200); assert.equal(r.sms.length, 1);
    assert.ok(r.sms[0].body.includes("+998900000003")); assert.equal(r.status.length, 0);
  }
});
test("Telerivet rad etsa Bitrix'ga undelivered boradi", async () => {
  trStatus = "xato";
  const r = await run({ ...SMS, "auth[access_token]": "yaxshi" });
  assert.equal(r.status.length, 1); assert.ok(r.status[0].body.includes("undelivered"));
});
test("ichki so'rov: id va holat qaytadi; rad etilsa qayta urinsa bo'ladi, timeout'da bo'lmaydi", async () => {
  assert.deepEqual((await ichki(SMS)).out, { ok: true, id: "SM1", status: "queued" });
  trStatus = "xato"; let r = await ichki(SMS); assert.equal(r.code, 502); assert.equal(r.out.qayta, true);
  trStatus = "osilib"; r = await ichki(SMS); assert.equal(r.code, 502); assert.equal(r.out.qayta, false);
});
test("holat: ketmaganlar va faqat pul haqidagi operator xabari", async () => {
  const { out } = await ichki({ action: "holat", since: 1 });
  assert.equal(out.ketmagan.length, 1); assert.deepEqual(out.operator.map((x) => x.id), ["I1"]); assert.equal(out.telefon_ulangan, 123);
});
