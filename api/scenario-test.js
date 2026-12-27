import { timingSafeEqual, randomUUID, randomInt } from "node:crypto";
import { askGemini, generateFishAudio, uploadYandexSound, pollYandexProcessing, fitAliceText } from "./index.js";

const SCENARIO_NAME = "Тест Джарвиса";
const SKILL_ID = "4156690f-a047-4dcc-970b-743994f7f3a1";
const BASE = "https://api.iot.yandex.net/v1.0";

function authorized(req) {
  const expected = process.env.JARVIS_DIAGNOSTIC_TOKEN;
  const raw = req.body;
  const body = typeof raw === "string" || Buffer.isBuffer(raw)
    ? Object.fromEntries(new URLSearchParams(String(raw)))
    : raw || {};
  const provided = req.headers["x-jarvis-diagnostic-token"] ?? body.token;
  if (typeof provided !== "string") return false;
  const equal = (secret) => {
    if (!secret) return false;
    const a = Buffer.from(secret), b = Buffer.from(provided);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  if (equal(expected)) return true;
  const [expires, temporary] = (process.env.JARVIS_SCENARIO_TEST_CODE || "").split(":");
  return Number(expires) > Date.now() && equal(temporary);
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const reply = (status, message) => {
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    return res.status(status).send(message);
  };
  if (req.method === "GET") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Content-Security-Policy", "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    return res.status(200).send(`<!doctype html><html lang="ru"><meta charset="utf-8"><title>Тест Джарвиса</title><h1>Проверка запуска сценария</h1><p>Введите временный код для проверки или существующий JARVIS_DIAGNOSTIC_TOKEN. Сервер задаст Gemini случайный простой вопрос, создаст новый голосовой ответ и запустит только сценарий «Тест Джарвиса».</p><form method="post"><label>Диагностический токен <input type="password" name="token" autocomplete="off" required></label> <button type="submit">Создать новый ответ и воспроизвести</button></form></html>`);
  }
  if (req.method !== "POST") return reply(405, "Method not allowed");
  if (!authorized(req)) return reply(401, "Неверный диагностический токен.");
  const token = process.env.YANDEX_IOT_TOKEN;
  if (!token) return reply(503, "YANDEX_IOT_TOKEN не настроен.");
  let stage = "scenario_lookup";
  try {
    const headers = { Authorization: "Bearer " + token, Accept: "application/json" };
    const info = await fetch(BASE + "/user/info", { headers, signal: AbortSignal.timeout(6000), redirect: "error" });
    if (!info.ok) return reply(502, "Яндекс не предоставил список сценариев. HTTP " + info.status);
    const data = await info.json();
    if (data.status !== "ok") return reply(502, "Яндекс вернул ошибку списка сценариев.");
    const scenarios = Array.isArray(data.scenarios) ? data.scenarios.filter(s => s.name === SCENARIO_NAME && s.is_active === true) : [];
    if (scenarios.length !== 1 || typeof scenarios[0].id !== "string") {
      return reply(404, "Не найден ровно один активный сценарий «Тест Джарвиса».");
    }
    stage = "gemini";
    const started = Date.now();
    const question = "Сколько секунд в " + randomInt(2,10) + " минутах? Ответь одним коротким предложением, начни с «Сэр».";
    const answer = fitAliceText(await askGemini(question, [], "", 3500));
    stage = "fish";
    const audio = await generateFishAudio(answer, 25000);
    stage = "upload";
    const filename = "jarvis-cloud-test-" + Date.now() + "-" + randomUUID().replace(/-/g,"") + ".mp3";
    const sound = await uploadYandexSound(SKILL_ID, audio, 12000, filename);
    stage = "processing";
    if (sound.isProcessed !== true) {
      const p = await pollYandexProcessing(SKILL_ID, sound.id, 12000);
      if (!p.processed) return reply(502, "Новый звук не успел обработаться; сценарий не запущен.");
    }
    stage = "scenario_launch";
    const result = await fetch(BASE + "/scenarios/" + encodeURIComponent(scenarios[0].id) + "/actions", {
      method: "POST", headers, signal: AbortSignal.timeout(6000), redirect: "error"
    });
    if (!result.ok) return reply(502, "Запуск сценария отклонён. HTTP " + result.status);
    const outcome = await result.json();
    if (outcome.status !== "ok") return reply(502, "Яндекс сообщил об ошибке запуска.");
    return reply(200, "Яндекс принял запуск сценария.\nВопрос: " + question + "\nОтвет: " + answer + "\nПодготовка и запуск: " + (Date.now()-started) + " мс.\nПроверьте звук на Миди.");
  } catch {
    return reply(502, "Ошибка этапа: " + stage + ". Сценарий не подтверждён.");
  }
}
