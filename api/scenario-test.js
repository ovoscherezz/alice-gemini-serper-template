import { timingSafeEqual } from "node:crypto";

const SCENARIO_NAME = "Тест Джарвиса";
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
    return res.status(200).send(`<!doctype html><html lang="ru"><meta charset="utf-8"><title>Тест Джарвиса</title><h1>Проверка запуска сценария</h1><p>Введите временный код для проверки или существующий JARVIS_DIAGNOSTIC_TOKEN. Сервер запустит только сценарий «Тест Джарвиса» один раз.</p><form method="post"><label>Диагностический токен <input type="password" name="token" autocomplete="off" required></label> <button type="submit">Запустить на Миди</button></form></html>`);
  }
  if (req.method !== "POST") return reply(405, "Method not allowed");
  if (!authorized(req)) return reply(401, "Неверный диагностический токен.");
  const token = process.env.YANDEX_IOT_TOKEN;
  if (!token) return reply(503, "YANDEX_IOT_TOKEN не настроен.");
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
    const result = await fetch(BASE + "/scenarios/" + encodeURIComponent(scenarios[0].id) + "/actions", {
      method: "POST", headers, signal: AbortSignal.timeout(6000), redirect: "error"
    });
    if (!result.ok) return reply(502, "Запуск сценария отклонён. HTTP " + result.status);
    const outcome = await result.json();
    if (outcome.status !== "ok") return reply(502, "Яндекс сообщил об ошибке запуска.");
    return reply(200, "Яндекс принял запуск сценария. Проверьте звук на Миди.");
  } catch {
    return reply(502, "Ошибка связи с API Яндекса.");
  }
}
