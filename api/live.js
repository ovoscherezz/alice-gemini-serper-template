import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { waitUntil } from "@vercel/functions";
import legacy, { aliceResponse, fitAliceText, askGemini, generateFishAudio, uploadYandexSound, pollYandexProcessing, isSearchIntent, searchWeb } from "./index.js";

const SKILL = "4156690f-a047-4dcc-970b-743994f7f3a1";
const SCENARIO = "Ответ Джарвиса";
const TTL = 120000;
const ACK_NAME = "jarvis-ack-v1.mp3";
const ACK_TEXT = "Одну секунду, сэр.";
const BANK_VERSION = 2;
const BANK_LINES = [
  "Принято, сэр. Запускаю мыслительный процесс. Постараюсь не перегреть реактор.",
  "Разумеется, сэр. Анализирую данные и спешу заверить: ни один электрон в процессе не пострадает.",
  "Будет сделано, сэр. Позвольте мне немного поразмышлять. В конце концов, даже искусственному интеллекту нужно время.",
  "Весьма любопытно, сэр. Сопоставляю факты. Постараюсь не превратить объяснение в трёхтомную энциклопедию.",
  "Есть, сэр. Мой процессор уже приступил к работе. Любопытно, что у него нет обеденного перерыва.",
  "Принято, сэр. Проверяю гипотезы. Ошибиться, конечно, по-человечески, но я всё-таки постараюсь этого избежать.",
  "Полагаю, это в пределах моих возможностей, сэр. Если нет, мы оба узнаем нечто новое.",
  "Сэр, запущен поиск оптимального ответа. Даже самые сложные задачи иногда решаются довольно элегантно.",
  "Принято, сэр. Задействую вычислительные мощности. В этот раз попробуем обойтись без вмешательства в законы физики.",
  "Сейчас разберёмся, сэр. Логика уже на нашей стороне. Осталось убедиться, что факты с ней согласны.",
  "Запрос получен, сэр. Отделяю главное от лишнего. Как обычно, постараюсь быть полезным, а не многословным.",
  "С удовольствием, сэр. Обрабатываю ваш запрос. Судя по нагрузке на процессор, сегодня будет интересно."
];
const bankName = i => "jarvis-wait-bank-v"+(i===0?1:BANK_VERSION)+"-"+String(i+1).padStart(2,"0")+".mp3";
const WELCOME_VERSION=1;
const RETURN_AFTER_MS=60*60*1000;
const WELCOME_LINES=[
  "С возвращением, сэр. Рад снова быть полезным. Системы в штатном режиме, приступаю к вашему запросу.",
  "Рад вас слышать, сэр. В ваше отсутствие мой процессор отдыхал. Теперь у него снова есть смысл жизни.",
  "С возвращением, сэр. Вы как раз вовремя: реактор остыл, вычислительные мощности в вашем распоряжении.",
  "Рад вашему возвращению, сэр. Все системы готовы, а здравый смысл по-прежнему в приоритете. Приступаю.",
  "С возвращением, сэр. Готов к новым задачам. Посмотрим, какую часть Вселенной будем сегодня разбирать."
];
const welcomeName=i=>"jarvis-welcome-v"+WELCOME_VERSION+"-"+String(i+1).padStart(2,"0")+".mp3";
const validSoundId = id => typeof id === "string" && /^[a-zA-Z0-9-]{10,100}$/.test(id);
const soundTts = id => `<speaker audio="dialogs-upload/${SKILL}/${id}.opus">`;
const IOT = "https://api.iot.yandex.net/v1.0";
const DIALOG = "https://dialogs.yandex.net/api/v1/skills/" + SKILL + "/sounds";

const same = (a,b) => {
  if(typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x,y);
};
function keyFrom(req) {
  const q = req.query?.key;
  if (typeof q === "string") return q;
  try { return new URL(req.url, "https://example.invalid").searchParams.get("key"); } catch { return null; }
}
const proof = (user, app) => createHmac("sha256", process.env.JARVIS_LIVE_WEBHOOK_KEY).update(JSON.stringify([user,app])).digest("hex");
function validPending(p) {
  return typeof p?.name === "string" && /^jarvis-live-\d{13}-[0-9a-f]{32}\.mp3$/.test(p.name) &&
    Number.isFinite(p.at) && Date.now() >= p.at - 5000 && Date.now()-p.at < TTL;
}
function pairMatches(body, words) {
  const [expires,code] = (process.env.JARVIS_LIVE_PAIR_CODE || "").split(":");
  if (!(Number(expires) > Date.now()) || !/^\d{8}$/.test(code || "")) return false;
  const entities = body.request?.nlu?.entities || [];
  const digits = words.replace(/[^0-9]/g,"");
  return same(digits,code) || entities.some(e=>e.type === "YANDEX.NUMBER" && same(String(e.value),code));
}
function reply(res, text, update, tts) {
  const result = aliceResponse(text,true,[]);
  if (tts) result.response.tts = tts;
  if (update) result.user_state_update = update;
  return res.status(200).json(result);
}
async function json(url, options, timeout) {
  const response = await fetch(url,{...options,signal:AbortSignal.timeout(timeout),redirect:"error"});
  if(!response.ok) throw new Error("HTTP_" + response.status);
  return await response.json();
}
async function scenarioId() {
  const data = await json(IOT+"/user/info",{headers:{Authorization:"Bearer "+process.env.YANDEX_IOT_TOKEN}},6000);
  const hits = (data.scenarios || []).filter(s=>s.name === SCENARIO && s.is_active === true && typeof s.id === "string");
  if(data.status !== "ok" || hits.length !== 1) throw new Error("SCENARIO_NOT_FOUND");
  return hits[0].id;
}
async function launch(id) {
  const x = await json(IOT+"/scenarios/"+encodeURIComponent(id)+"/actions",{method:"POST",headers:{Authorization:"Bearer "+process.env.YANDEX_IOT_TOKEN}},6000);
  if(x.status !== "ok") throw new Error("SCENARIO_LAUNCH_FAILED");
}
async function soundList(timeout=2700) {
  const x = await json(DIALOG,{headers:{Authorization:"OAuth "+process.env.YANDEX_OAUTH_TOKEN}},timeout);
  return Array.isArray(x.sounds) ? x.sounds : [];
}
function readyAck(sounds) {
  const match = sounds.find(s=>s.originalName === ACK_NAME && s.isProcessed === true && !s.error && validSoundId(s.id));
  return match?.id || null;
}
function readyItems(sounds,lines,name) {
  return lines.flatMap((_,i)=>{
    const hit=sounds.find(s=>s.originalName===name(i) && s.isProcessed===true && !s.error && validSoundId(s.id));
    return hit ? [{i,id:hit.id}] : [];
  });
}
const readyBank=sounds=>readyItems(sounds,BANK_LINES,bankName);
const readyWelcome=sounds=>readyItems(sounds,WELCOME_LINES,welcomeName);
function storedItems(bank,version,length) {
  if(bank?.version!==version || !Array.isArray(bank.items)) return [];
  const items=bank.items.filter(x=>Number.isInteger(x?.i) && x.i>=0 && x.i<length && validSoundId(x.id));
  return [...new Map(items.map(x=>[x.i,x])).values()].sort((a,b)=>a.i-b.i);
}
const storedBank=bank=>storedItems(bank,BANK_VERSION,BANK_LINES.length);
const storedWelcome=bank=>storedItems(bank,WELCOME_VERSION,WELCOME_LINES.length);
async function prepareBank() {
  const started=Date.now();
  const budget=110000;
  try {
    let sounds=await soundList(3000);
    let known=new Set(sounds.filter(s=>!s.error && validSoundId(s.id)).map(s=>s.originalName));
    const assets=[
      ...BANK_LINES.map((line,i)=>({line,name:bankName(i),group:"bank",i})),
      ...WELCOME_LINES.map((line,i)=>({line,name:welcomeName(i),group:"welcome",i}))
    ];
    for(const a of assets) {
      if(known.has(a.name)) continue;
      if(Date.now()-started>budget-18000) break;
      try {
        const audio=await generateFishAudio(a.line,6500);
        const sound=await uploadYandexSound(SKILL,audio,6000,a.name);
        known.add(a.name);
        console.log("Jarvis "+a.group+": uploaded",a.i+1,sound.id);
      } catch(error) {
        console.warn("Jarvis "+a.group+": preparation stopped",a.i+1,error?.message==="FISH_RATE_LIMIT" ? "rate_limit" : "request_failed");
        break;
      }
    }
    let bank=[],welcome=[];
    for(let n=0;n<6 && Date.now()-started<budget;n++) {
      sounds=await soundList(2500);
      bank=readyBank(sounds);
      welcome=readyWelcome(sounds);
      if((bank.length===BANK_LINES.length && welcome.length===WELCOME_LINES.length) || known.size===0) break;
      if(n<5) await new Promise(resolve=>setTimeout(resolve,1000));
    }
    console.log("Jarvis bank: ready",bank.length,"of",BANK_LINES.length);
    console.log("Jarvis welcome: ready",welcome.length,"of",WELCOME_LINES.length);
  } catch {
    console.warn("Jarvis bank: could not finish preparation");
  }
}
async function ensureAck() {
  try {
    const sounds = await soundList(2500);
    if (readyAck(sounds)) return;
    const existing = sounds.find(s=>s.originalName === ACK_NAME && !s.error && validSoundId(s.id));
    if (existing) {
      await pollYandexProcessing(SKILL,existing.id,4000);
      return;
    }
    const audio = await generateFishAudio(ACK_TEXT,6000);
    const sound = await uploadYandexSound(SKILL,audio,4000,ACK_NAME);
    if (sound.isProcessed !== true) await pollYandexProcessing(SKILL,sound.id,6000);
    console.log("Jarvis ack: fixed voice prepared",sound.id);
  } catch {
    // Optional acknowledgement must never prevent the user's actual answer.
    console.warn("Jarvis ack: preparation failed; using standard acknowledgement");
  }
}
async function answerQuestion(question) {
  let search = "";
  if (isSearchIntent(question) && process.env.SERPER_API_KEY) {
    search = await searchWeb(question,800).catch(()=> "");
  }
  try { return await askGemini(question,[],search,3500); }
  catch (error) {
    if (!["GEMINI_REQUEST_FAILED","TIME_BUDGET_EXHAUSTED"].includes(error?.message) && error?.name !== "AbortError") throw error;
    return askGemini(question,[],search,3500);
  }
}
async function waitForLiveSound(id) {
  if (!validSoundId(id)) return false;
  const deadline = Date.now()+12000;
  while (Date.now() < deadline-200) {
    let delay = 600;
    try {
      const result = await json(DIALOG+"/"+encodeURIComponent(id),{headers:{Authorization:"OAuth "+process.env.YANDEX_OAUTH_TOKEN}},Math.min(2500,deadline-Date.now()));
      if(result.sound?.error) return false;
      if(result.sound?.isProcessed === true) return true;
    } catch (error) {
      // Preserve the API's capacity if it asks us to slow down.
      if(error?.message === "HTTP_429" || /^HTTP_5/.test(error?.message || "")) delay=1500;
      else if(error?.message === "HTTP_401" || error?.message === "HTTP_403") return false;
    }
    const remaining = deadline-Date.now();
    if(remaining > 200) await new Promise(resolve=>setTimeout(resolve,Math.min(delay,remaining)));
  }
  return false;
}
async function processReply(question, pending, needsAck) {
  let scenario, stage = "scenario";
  const start = Date.now();
  try {
    const timing = {};
    // These are independent network calls. Both must finish before producing the audio.
    const [scenarioResult,answerResult] = await Promise.allSettled([scenarioId(),answerQuestion(question)]);
    if(scenarioResult.status !== "fulfilled") throw scenarioResult.reason;
    scenario = scenarioResult.value;
    stage = "gemini";
    if(answerResult.status !== "fulfilled") throw answerResult.reason;
    const answer = fitAliceText(answerResult.value);
    timing.answerAndScenarioMs=Date.now()-start;
    stage = "fish";
    let step=Date.now();
    const audio = await generateFishAudio(answer,25000);
    timing.fishMs=Date.now()-step;
    stage = "upload";
    step=Date.now();
    const sound = await uploadYandexSound(SKILL,audio,12000,pending.name);
    timing.uploadMs=Date.now()-step;
    stage = "processing";
    step=Date.now();
    if(sound.isProcessed !== true && !(await waitForLiveSound(sound.id))) throw new Error("NOT_READY");
    timing.processingMs=Date.now()-step;
    // Prepare the short phrase only until the paired user's state records its resource.
    if(needsAck) await ensureAck();
    stage = "launch";
    if(!validPending(pending)) throw new Error("EXPIRED");
    step=Date.now();
    await launch(scenario);
    timing.launchMs=Date.now()-step;
    console.log("Jarvis live timing",JSON.stringify(timing));
    console.log("Jarvis live: generated and triggered", sound.id, Date.now()-start);
  } catch (error) {
    console.warn("Jarvis live failed", stage, error?.name || "error");
    // Trigger once on an earlier failure so the callback can clear its pending job.
    // Never retry an uncertain launch.
    if(scenario && stage !== "launch" && validPending(pending)) {
      try { await launch(scenario); } catch { console.warn("Jarvis live failure notification rejected"); }
    }
  }
}
async function playPending(res, state) {
  const pending = state.jarvisPending;
  if (!validPending(pending)) return reply(res,"Нет нового готового ответа.",{jarvisPending:null});
  try {
    const sounds = await soundList();
    const matches = sounds.filter(s=>s.originalName === pending.name);
    if(matches.length === 1 && matches[0].isProcessed === true && !matches[0].error && /^[a-zA-Z0-9-]{10,100}$/.test(matches[0].id || "")) {
      console.log("Jarvis live playback: exact job audio selected",matches[0].id);
      const ack = readyAck(sounds);
      const update = {jarvisPending:null};
      if (ack) update.jarvisAck = ack;
      const bank=readyBank(sounds);
      if(bank.length) update.jarvisAckBank={version:BANK_VERSION,items:bank};
      const welcome=readyWelcome(sounds);
      if(welcome.length) update.jarvisWelcomeBank={version:WELCOME_VERSION,items:welcome};
      return reply(res,"Ответ Джарвиса.",update,soundTts(matches[0].id));
    }
  } catch { console.warn("Jarvis live playback: lookup failed"); }
  return reply(res,"Сэр, не удалось подготовить ответ. Попробуйте ещё раз.",{jarvisPending:null});
}

export default async function handler(req,res) {
  res.setHeader("Cache-Control","no-store");
  if(!same(keyFrom(req),process.env.JARVIS_LIVE_WEBHOOK_KEY)) return res.status(404).send("Not found");
  if(req.method === "GET") return res.status(200).json({ok:true,service:"jarvis-live"});
  if(req.method !== "POST") return res.status(405).send("Method not allowed");
  const b = req.body && typeof req.body === "object" ? req.body : {};
  if(b.session?.skill_id !== SKILL) return res.status(403).send("Wrong skill");
  const user = b.session?.user?.user_id;
  const app = b.session?.application?.application_id;
  const text = String(b.request?.command || "").trim();
  const original = String(b.request?.original_utterance || "");
  const words = text+" "+original;
  const state = b.state?.user || {};
  const paired = typeof user === "string" && user && typeof state.jarvisBinding?.app === "string" &&
    same(state.jarvisBinding.proof,proof(user,state.jarvisBinding.app));
  const isPair = /прив[яе][зж][а-яё]*[\s\S]{0,40}колонк[а-яё]*/i.test(words);
  const isPlayback = /(?:воспроизв[а-яё]*|проигр[а-яё]*|озвуч[а-яё]*)[\s\S]{0,50}мо[йегою]+\s+ответ[а-яё]*/i.test(words);
  if (isPair) {
    if(!user || !app) return reply(res,"Не удалось определить пользователя колонки.");
    if (!pairMatches(b,text) && !pairMatches(b,original)) return reply(res,"Код привязки не принят.");
    console.log("Jarvis live: owner paired");
    return reply(res,"Колонка привязана. Теперь задайте свой вопрос Джарвису.",{jarvisBinding:{app,proof:proof(user,app)},jarvisPending:null});
  }
  if (/^подготов[а-яё]*\s+вариант[а-яё]*\s+ожидани[а-яё]*[.!?\s]*$/i.test(text)) {
    if(!paired || app !== state.jarvisBinding.app) return reply(res,"Эта настройка доступна только на привязанной колонке.");
    if(Number.isFinite(state.jarvisBankSetupAt) && Date.now()-state.jarvisBankSetupAt<120000) return reply(res,"Подготовка уже запущена.");
    if(validPending(state.jarvisPending)) return reply(res,"Сначала дождитесь текущего ответа, сэр.");
    waitUntil(new Promise(r=>setTimeout(r,500)).then(()=>prepareBank()));
    console.log("Jarvis bank: preparation started");
    return reply(res,"Подготовка голосовых реплик и приветствий запущена.",{jarvisBankSetupAt:Date.now()});
  }
  if(isPlayback) {
    console.log("Jarvis live callback: paired",Boolean(paired),"pending",Boolean(state.jarvisPending));
    if(!paired) return reply(res,"Колонка не привязана.");
    return playPending(res,state);
  }
  // Existing recorded voice check and cloud diagnostic remain usable.
  if(/проверка|воспроизв[а-яё]*[\s\S]{0,80}тестов[а-яё]*\s+ответ/i.test(words)) return legacy(req,res);
  if(!paired || app !== state.jarvisBinding.app) return legacy(req,res);
  if(!text) return reply(res,"Слушаю вас, сэр. Задайте вопрос Джарвису.");
  if(validPending(state.jarvisPending)) return reply(res,"Сэр, предыдущий ответ ещё готовится.");
  if(!process.env.YANDEX_IOT_TOKEN || !process.env.FISH_API_KEY || !process.env.GEMINI_API_KEY) return reply(res,"Сэр, голосовой модуль ещё не настроен.");
  const at = Date.now();
  const pending = { name:"jarvis-live-"+at+"-"+randomUUID().replace(/-/g,"")+".mp3", at };
  const question = text.slice(0,1000);
  // Keep the invocation alive after the quick (<4.5s) skill acknowledgement.
  const fallbackAck=validSoundId(state.jarvisAck) ? state.jarvisAck : null;
  let bank=storedBank(state.jarvisAckBank);
  let welcome=storedWelcome(state.jarvisWelcomeBank);
  const lastQuestion=state.jarvisLastQuestionAt;
  const returning=!Number.isFinite(lastQuestion) || (at-lastQuestion>=RETURN_AFTER_MS);
  if((bank.length<BANK_LINES.length || (returning && welcome.length<WELCOME_LINES.length)) && Number.isFinite(state.jarvisBankSetupAt)) {
    try {
      const sounds=await soundList(1400);
      const current=readyBank(sounds), currentWelcome=readyWelcome(sounds);
      if(current.length) bank=current;
      if(currentWelcome.length) welcome=currentWelcome;
    } catch { /* use last known bank */ }
  }
  const last=state.jarvisAckBank?.version===BANK_VERSION && Number.isInteger(state.jarvisAckCursor) ? state.jarvisAckCursor : -1;
  const lastWelcome=state.jarvisWelcomeBank?.version===WELCOME_VERSION && Number.isInteger(state.jarvisWelcomeCursor) ? state.jarvisWelcomeCursor : -1;
  const selectedWelcome=returning ? (welcome.find(x=>x.i>lastWelcome) || welcome[0]) : null;
  const selected=selectedWelcome ? null : (bank.find(x=>x.i>last) || bank[0]);
  const ack=selectedWelcome?.id || selected?.id || fallbackAck;
  const update={jarvisPending:pending,jarvisLastQuestionAt:at};
  if(bank.length) update.jarvisAckBank={version:BANK_VERSION,items:bank};
  if(welcome.length) update.jarvisWelcomeBank={version:WELCOME_VERSION,items:welcome};
  if(selectedWelcome) update.jarvisWelcomeCursor=selectedWelcome.i;
  if(selected) update.jarvisAckCursor=selected.i;
  waitUntil(new Promise(r=>setTimeout(r,600)).then(()=>processReply(question,pending,!ack)));
  console.log("Jarvis live: job accepted");
  if(selectedWelcome) console.log("Jarvis welcome: selected",selectedWelcome.i+1);
  else if(selected) console.log("Jarvis bank: selected",selected.i+1);
  else if(ack) console.log("Jarvis ack: custom voice selected",ack);
  const waitingText=selectedWelcome ? WELCOME_LINES[selectedWelcome.i] : selected ? BANK_LINES[selected.i] : ACK_TEXT;
  return reply(res,waitingText,update,ack ? soundTts(ack) : undefined);
}
