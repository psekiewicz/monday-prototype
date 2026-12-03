// app.js — wszystko, co dotyka przeglądarki: kamera, czujniki, modele
// MediaPipe, rysowanie HUD-u, dotyk, mowa. Logika "na liczbach" jest w core.js.

import * as C from './core.js?v=12'; // numer wersji: patrz index.html

// ---------------------------------------------------------------------------
// Ustawienia techniczne
// ---------------------------------------------------------------------------

const MP_VERSION = '1.2.3';
const MODELS_CDN = 'https://storage.googleapis.com/mediapipe-models';
// Skąd brać bibliotekę i modele. W aplikacji (APK) są w środku, więc działa bez sieci;
// gdyby czegoś brakowało, próbujemy jeszcze z internetu. W przeglądarce: tylko internet.
const SOURCES = [
  { name: 'lokalnie', mp: './mp', models: './mp/models', onlyNative: true },
  { name: 'sieć', mp: `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`, models: null },
];
const MODEL_FILES = {
  // GestureRecognizer = punkty dłoni + sieć rozpoznająca gesty (✌ 👍 👎 ✊ 🖐 ☝).
  gesture: ['gesture_recognizer.task', 'gesture_recognizer/gesture_recognizer/float16/latest/gesture_recognizer.task'],
  objects: ['efficientdet_lite0.tflite', 'object_detector/efficientdet_lite0/float16/latest/efficientdet_lite0.tflite'],
  // ImageEmbedder = "odcisk wyglądu" wycinka obrazu; porównujemy go, żeby rozpoznać tę samą osobę/rzecz.
  embed: ['mobilenet_v3_small.tflite', 'image_embedder/mobilenet_v3_small/float32/latest/mobilenet_v3_small.tflite'],
};
const modelUrl = (src, key) => (src.models ? `${src.models}/${MODEL_FILES[key][0]}` : `${MODELS_CDN}/${MODEL_FILES[key][1]}`);

// Aplikacja Android (Capacitor) ma natywną wtyczkę do mowy; przeglądarka ma Web Speech API.
const NATIVE = window.Capacitor?.Plugins?.MondayNative || null;
const STORE_KEY = 'monday.v1';
const AUTOSTART_KEY = 'monday.autostart'; // ustawiane przed przeładowaniem po resecie

const COL = { amber: '#ff9f1c', bone: '#f2e9d8', red: '#ff5a4d', ink: '#0c0b09' };
const FONT = '11px ui-monospace, "SFMono-Regular", "Roboto Mono", "DejaVu Sans Mono", Menlo, monospace';
const HAND_LINKS = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10],
  [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18],
  [18, 19], [19, 20], [0, 17],
];
const PIN_HIT_PX = 30;      // promień "trafienia" w pinezkę palcem/kursorem
const MINI_R = 54;          // promień małej mapy (px)
const MINI_RANGE_M = 3;     // zasięg małej mapy (m)

// ---------------------------------------------------------------------------
// Elementy strony i stan
// ---------------------------------------------------------------------------

const $ = (id) => document.getElementById(id);
const el = {
  video: $('video'), hud: $('hud'), room: $('room'), perf: $('perf'),
  mic: $('mic'), cap: $('caption'), card: $('card'), start: $('start'),
};
const ctx = el.hud.getContext('2d');

const S = {
  started: false,
  W: 0, H: 0, dpr: 1,                       // rozmiar ekranu (CSS px)
  yaw: null, pitch: 0,                      // kierunek kamery (wygładzony)
  gotAbsolute: false, gotAnyOrientation: false,
  // modele
  vision: null, hand: null, objects: null, embedder: null, handDelegate: '', objDelegate: '', src: null,
  handTs: 0, objTs: 0, lastVideoTime: -1, frameNo: 0,
  handAvgMs: 0, objMs: 0, embMs: 0, nextObjAt: 0, detAt: 0, embedQueue: [],
  // wyniki
  landmarks: null, gesture: { pose: 'none', fresh: false, cursor: null, pinchStart: false },
  mlGesture: null,
  // interakcja
  mapBig: false, selectedPinId: null, highlightId: null, highlightUntil: 0,
  hold: { kind: null, progress: 0 }, fx: [],
  // głos
  rec: null, voiceBlocked: false, armedUntil: 0, speakingUntil: 0, restartDelay: 300,
  wipePendingUntil: 0,                      // do kiedy czekamy na "tak" po "reset"
  storageOk: true,
  sat: 0, sab: 0,                           // marginesy bezpieczne (notch, pasek nawigacji)
};

const tracker = new C.GestureTracker();
const actions = new C.GestureActions();
const objects = new C.Tracker(); // trwałe obiekty i osoby (z numerami)

let store = loadState();
let peopleVecs = [];   // zapamiętane osoby z rozpakowanym wyglądem: [{ id, name, vecs }]
const pinVecCache = new Map();
refreshPeople();

function refreshPeople() {
  peopleVecs = (store.people || []).map((p) => ({
    id: p.id, name: p.name, vecs: p.embs.map(C.unpackEmbedding).filter(Boolean),
  }));
}
function pinVec(pin) {
  if (!pin.emb) return null;
  if (!pinVecCache.has(pin.emb)) pinVecCache.set(pin.emb, C.unpackEmbedding(pin.emb));
  return pinVecCache.get(pin.emb);
}

// ---------------------------------------------------------------------------
// Pamięć (localStorage w try/catch — bez niego też działa, tylko nie pamięta)
// ---------------------------------------------------------------------------

function loadState() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const s = C.sanitizeState(JSON.parse(raw));
      if (s) return s;
    }
  } catch (e) {
    S.storageOk = false;
  }
  return C.createState();
}

function saveState() {
  if (S.reloading) return; // reset w toku — nie zapisuj starego stanu z powrotem
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
  } catch (e) {
    if (S.storageOk) caption('Pamięć niedostępna — pinezki znikną po zamknięciu', { ms: 6000, important: true });
    S.storageOk = false;
  }
  el.room.textContent = C.currentRoom(store).name;
}

// ---------------------------------------------------------------------------
// Podpis na dole, karta szczegółów, mowa
// ---------------------------------------------------------------------------

let capTimer = 0;
let capImportantUntil = 0;
/** Podpis na dole. important: ważny komunikat (błąd), którego zwykłe podpisy nie zasłonią. */
function caption(text, { ms = 3500, tone = '', important = false } = {}) {
  const now = performance.now();
  if (!important && now < capImportantUntil) return;
  capImportantUntil = important ? now + ms : 0;
  el.cap.textContent = text;
  el.cap.className = `hud show ${tone}`; // 'hud' musi zostać (to ona daje position: fixed)
  clearTimeout(capTimer);
  capTimer = setTimeout(() => (el.cap.className = `hud ${tone}`), ms);
}

let cardTimer = 0;
function showCard(pin, room) {
  const when = new Date(pin.t).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const label = pin.label ? C.labelPl(pin.label) : 'punkt';
  el.card.replaceChildren(
    line(pin.name, 'name'),
    line(`${label} · ${C.fmtDist(pin.dist)} · ${Math.round(pin.bearing)}°`),
    ...(pin.note ? [line(pin.note, 'note')] : []),
    line(`${when} · ${room.name}`, 'dim'),
  );
  el.card.className = 'hud show';
  clearTimeout(cardTimer);
  cardTimer = setTimeout(() => (el.card.className = 'hud'), 7000);
}
function line(text, cls = '') {
  const d = document.createElement('div');
  d.textContent = text;
  if (cls) d.className = cls;
  return d;
}

let plVoice = null;
function pickVoice() {
  try {
    const vs = speechSynthesis.getVoices();
    plVoice = vs.find((v) => v.lang === 'pl-PL') || vs.find((v) => v.lang && v.lang.startsWith('pl')) || null;
  } catch (e) { /* brak syntezy */ }
}

/** Mówi i pokazuje tekst. Na czas mówienia ignorujemy mikrofon (żeby nie słyszał sam siebie). */
function say(text, tone = '') {
  caption(text, { ms: Math.max(3000, text.length * 90), tone, important: true }); // odpowiedź na pytanie wygrywa
  if (NATIVE) {
    // Android: natywny syntezator; na czas mówienia wtyczka sama wyłącza słuchanie.
    S.speakingUntil = performance.now() + 600 + text.length * 80;
    NATIVE.speak({ text, lang: C.VOICE.LANG, rate: 1.05 }).catch(() => {});
    return;
  }
  if (!('speechSynthesis' in window)) return;
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = C.VOICE.LANG;
    if (plVoice) u.voice = plVoice;
    u.rate = 1.05;
    S.speakingUntil = performance.now() + 600 + text.length * 80;
    u.onend = () => (S.speakingUntil = performance.now() + 350);
    speechSynthesis.speak(u);
  } catch (e) { /* trudno, został podpis */ }
}

function setMic(mode) {
  el.mic.className = `hud ${mode}`; // mode: '', 'on', 'armed', 'off'
}

// ---------------------------------------------------------------------------
// Start: jedno dotknięcie → uprawnienia.
// Bez kamery ekran startowy zostaje i mówi, co jest nie tak; kolejne dotknięcie = ponowna próba.
// ---------------------------------------------------------------------------

const startMsg = $('start-msg');
const startTap = $('start-tap');

function showStartProblem(text) {
  startMsg.textContent = text;
  startMsg.classList.add('err');
  startTap.textContent = 'dotknij, aby spróbować ponownie';
}

// Przeglądarki wbudowane w aplikacje (Messenger, Instagram, Gmail…) często w ogóle nie dają kamery.
// (Nasza aplikacja Android też jest "przeglądarką w aplikacji", ale sama daje kamerę — jej to nie dotyczy.)
const IN_APP = !NATIVE && /FBAN|FBAV|FB_IAB|Instagram|Line\/|MicroMessenger|; wv\)|GSA\//i.test(navigator.userAgent);

const HINT_OPEN_IN_CHROME = 'Otwórz ten adres w Chrome (nie w podglądzie z Messengera, Gmaila itp.).';
const HINT_UNBLOCK = NATIVE
  ? 'Brak zgody na aparat. Ustawienia Androida → Aplikacje → Monday → Uprawnienia → Aparat → zezwól.'
  : 'Kamera jest zablokowana dla tej strony. W Chrome: ikonka obok adresu (albo ⋮ → Ustawienia → '
  + 'Ustawienia witryn → Kamera) → zezwól. Sprawdź też Ustawienia Androida → Aplikacje → Chrome → Uprawnienia → Aparat.';

// Jeszcze przed dotknięciem: czy coś już wiadomo?
(async () => {
  if (!window.isSecureContext) return showStartProblem('Strona musi być otwarta przez https://');
  if (!navigator.mediaDevices?.getUserMedia) return showStartProblem('Ta przeglądarka nie daje dostępu do kamery. ' + HINT_OPEN_IN_CHROME);
  if (IN_APP) startMsg.textContent = 'Wygląda na przeglądarkę w aplikacji. Jeśli kamera nie ruszy: ' + HINT_OPEN_IN_CHROME;
  try {
    const st = await navigator.permissions.query({ name: 'camera' });
    if (st.state === 'denied') showStartProblem(HINT_UNBLOCK);
  } catch (e) { /* nie każda przeglądarka umie zapytać */ }
})();

el.start.addEventListener('click', onStartTap);


let starting = false;
async function onStartTap(e) {
  const auto = e === 'auto'; // start po resecie, bez dotknięcia
  if (starting || S.started) return;
  starting = true;
  startMsg.classList.remove('err');
  startMsg.textContent = 'proszę o dostęp…';

  // iOS: pozwolenie na czujniki musi paść jako pierwsze, póki trwa "gest użytkownika".
  // Przy starcie po resecie gestu nie ma — wtedy poprosimy o dotknięcie później, jeśli będzie trzeba.
  try {
    if (!auto && orientNeedsPermission()) {
      S.orientPermission = await DeviceOrientationEvent.requestPermission();
    }
  } catch (e) { /* stara przeglądarka */ }

  const cam = await startCamera();
  starting = false;
  if (!cam.ok) {
    showStartProblem(cam.msg);
    return;
  }

  S.started = true;
  el.start.classList.add('gone');
  keepAwake();
  initOrientation();
  resize();
  requestAnimationFrame(loop);

  await askMic();
  startVoice();
  loadModels();
}

/** Włącza tylną kamerę. Zwraca { ok } albo { ok: false, msg } z wyjaśnieniem po polsku. */
async function startCamera() {
  if (!window.isSecureContext) return { ok: false, msg: 'Strona musi być otwarta przez https://' };
  if (!navigator.mediaDevices?.getUserMedia) {
    return { ok: false, msg: 'Ta przeglądarka nie daje dostępu do kamery. ' + HINT_OPEN_IN_CHROME };
  }
  const tries = [
    { audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: C.CAMERA.WIDTH }, height: { ideal: C.CAMERA.HEIGHT } } },
    { audio: false, video: { facingMode: { ideal: 'environment' } } },
    { audio: false, video: true }, // ostatnia deska ratunku: jakakolwiek kamera
  ];
  let err = null;
  for (const constraints of tries) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      el.video.srcObject = stream;
      await el.video.play().catch(() => {});
      return { ok: true };
    } catch (e) {
      err = e;
      console.warn('getUserMedia', JSON.stringify(constraints), e && e.name, e && e.message);
      // Odmowa nie zmieni się od innych ustawień — nie ma sensu próbować dalej.
      if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) break;
    }
  }
  const name = err && err.name;
  const msg = name === 'NotAllowedError' || name === 'SecurityError' ? (IN_APP ? HINT_OPEN_IN_CHROME : HINT_UNBLOCK)
    : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'Nie znaleziono kamery.'
    : name === 'NotReadableError' || name === 'AbortError' ? 'Kamera jest zajęta przez inną aplikację. Zamknij ją i spróbuj ponownie.'
    : `Kamera nie ruszyła (${name || 'nieznany błąd'}).`;
  return { ok: false, msg };
}

/** Prosimy o mikrofon od razu (jedno okienko na starcie), potem go zwalniamy dla rozpoznawania mowy. */
async function askMic() {
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach((t) => t.stop());
  } catch (e) {
    S.voiceBlocked = true;
    setMic('off');
    caption('Brak zgody na mikrofon — działa tylko dotyk i gesty', { ms: 7000, important: true });
  }
}

let wakeLock = null;
async function keepAwake() {
  try {
    wakeLock = await navigator.wakeLock?.request('screen');
  } catch (e) { /* nie każda przeglądarka pozwala */ }
}
document.addEventListener('visibilitychange', () => {
  if (!S.started) return;
  if (S.rec?.vosk) { // w tle nie słuchamy (bateria)
    if (document.hidden) S.rec.ac.suspend().catch(() => {}); else S.rec.ac.resume().catch(() => {});
  }
  if (document.visibilityState === 'visible') {
    keepAwake();
    restartVoiceSoon();
  }
});

// ---------------------------------------------------------------------------
// Orientacja (kompas)
// ---------------------------------------------------------------------------

const orientNeedsPermission = () =>
  typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function';

function initOrientation() {
  const handle = (e, absolute) => {
    let { alpha, beta, gamma } = e;
    if (typeof e.webkitCompassHeading === 'number') { // iOS: osobne pole z kompasem
      alpha = 360 - e.webkitCompassHeading;
      absolute = true;
    }
    if (alpha == null || beta == null || gamma == null) return;
    S.gotAnyOrientation = true;
    if (!absolute && S.gotAbsolute) return; // mamy lepsze źródło
    const { yaw, pitch } = C.yawPitchFromOrientation(alpha, beta, gamma);
    if (yaw != null) S.yaw = C.smoothAngle(S.yaw, yaw, C.ORIENT.SMOOTH);
    S.pitch += (pitch - S.pitch) * C.ORIENT.PITCH_SMOOTH;
  };
  window.addEventListener('deviceorientationabsolute', (e) => { S.gotAbsolute = true; handle(e, true); });
  window.addEventListener('deviceorientation', (e) => handle(e, e.absolute === true));
  setTimeout(() => {
    if (!S.gotAnyOrientation && orientNeedsPermission()) {
      // Przeglądarka chce zgody na czujniki, a o zgodę można prosić tylko po dotknięciu.
      S.needOrientPermission = true;
      caption('Dotknij ekranu, aby włączyć czujniki ruchu', { ms: 10000, important: true });
    } else if (!S.gotAnyOrientation) caption('Brak czujników ruchu — strzałki ←→↑↓ udają obrót', { ms: 6000 });
    else if (!S.gotAbsolute) caption('Brak kompasu — kierunki względne', { ms: 5000 });
  }, 2500);
}

// ---------------------------------------------------------------------------
// Modele MediaPipe
// ---------------------------------------------------------------------------

async function loadModels() {
  caption('ładuję modele…', { ms: 60000 });
  let mp = null;
  for (const src of SOURCES) {
    if (src.onlyNative && !window.Capacitor) continue;
    try {
      mp = await import(`${src.mp}/vision_bundle.mjs`);
      S.vision = await mp.FilesetResolver.forVisionTasks(`${src.mp}/wasm`);
      S.src = src;
      break;
    } catch (e) {
      console.warn('MediaPipe:', src.name, e);
      mp = null;
    }
  }
  if (!mp) {
    caption('Nie udało się wczytać modeli (sieć?) — działa kompas i głos', { ms: 8000, important: true });
    return;
  }
  S.mp = mp;
  const [hand, obj] = await Promise.allSettled([createModel('gesture'), createModel('objects')]);
  if (hand.status === 'fulfilled') { S.hand = hand.value.task; S.handDelegate = hand.value.delegate; }
  if (obj.status === 'fulfilled') { S.objects = obj.value.task; S.objDelegate = obj.value.delegate; }
  if (S.hand && S.objects) caption('gotowe · powiedz „Monday, pomoc”', { ms: 4000 });
  else if (S.objects) caption('Bez śledzenia dłoni — dotykaj obiektów', { ms: 6000, important: true });
  else if (S.hand) caption('Bez rozpoznawania obiektów', { ms: 6000, important: true });
  else caption('Modele się nie wczytały', { ms: 6000, important: true });

  // Wygląd (rozpoznawanie tych samych osób i rzeczy) — mniej pilne, wczytujemy na końcu.
  try {
    S.embedder = (await createModel('embed')).task;
  } catch (e) {
    caption('Bez rozpoznawania wyglądu — osoby i rzeczy liczone tylko po położeniu', { ms: 6000 });
  }
}

// Ustawienia każdego modelu: klasa MediaPipe, tryb pracy, opcje.
const MODEL_SETUP = {
  gesture: () => ({
    Cls: S.mp.GestureRecognizer, mode: 'VIDEO', delegates: ['GPU', 'CPU'],
    opts: {
      numHands: 1, minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5,
      cannedGesturesClassifierOptions: { scoreThreshold: 0.3 }, // własny próg: GESTURE.ML_MIN_SCORE
    },
  }),
  objects: () => ({
    Cls: S.mp.ObjectDetector, mode: 'VIDEO', delegates: ['GPU', 'CPU'],
    opts: { scoreThreshold: C.DETECT.SCORE, maxResults: C.DETECT.MAX_RESULTS },
  }),
  // Mały model, liczony rzadko — CPU wystarczy i nie zabiera pamięci karty graficznej.
  embed: () => ({ Cls: S.mp.ImageEmbedder, mode: 'IMAGE', delegates: ['CPU'], opts: { l2Normalize: true, quantize: false } }),
};

/** Tworzy model: najpierw z plików w aplikacji (jeśli są), potem z sieci; najpierw GPU, potem CPU. */
async function createModel(key, delegates) {
  const { Cls, mode, opts, delegates: def } = MODEL_SETUP[key]();
  const srcs = SOURCES.filter((src) => (src.onlyNative ? S.src === src : true));
  let lastErr;
  for (const src of srcs) {
    for (const delegate of delegates || def) {
      try {
        const task = await Cls.createFromOptions(S.vision, {
          baseOptions: { modelAssetPath: modelUrl(src, key), delegate },
          runningMode: mode,
          ...opts,
        });
        return { task, delegate };
      } catch (e) {
        lastErr = e;
        console.warn(`${key} ${src.name} ${delegate}:`, e);
      }
    }
  }
  throw lastErr;
}

/** Gdy GPU zawiedzie dopiero przy pracy, przełączamy ten model na CPU (raz). */
async function fallbackToCpu(which) {
  const isHand = which === 'hand';
  const task = isHand ? S.hand : S.objects;
  if (isHand) S.hand = null; else S.objects = null;
  try { task?.close(); } catch (e) { /* ignoruj */ }
  try {
    const r = await createModel(isHand ? 'gesture' : 'objects', ['CPU']);
    if (isHand) { S.hand = r.task; S.handDelegate = 'CPU'; } else { S.objects = r.task; S.objDelegate = 'CPU'; }
  } catch (e) {
    caption(isHand ? 'Śledzenie dłoni wyłączone' : 'Rozpoznawanie obiektów wyłączone', { ms: 5000 });
  }
}

// MediaPipe wymaga rosnących znaczników czasu, osobno dla każdego zadania.
const nextTs = (prev) => Math.max(prev + 1, Math.round(performance.now()));

const camNow = () => { const F = frame(); return { yaw: S.yaw ?? 0, pitch: S.pitch, w: F.w, h: F.h }; };

function runObjects(now) {
  const v = el.video;
  const t0 = performance.now();
  try {
    S.objTs = nextTs(S.objTs);
    const res = S.objects.detectForVideo(v, S.objTs);
    const dets = C.suppressDuplicates((res.detections || [])
      .filter((d) => d.boundingBox && d.categories?.length)
      .map((d) => ({
        label: d.categories[0].categoryName,
        score: d.categories[0].score,
        x: d.boundingBox.originX, y: d.boundingBox.originY,
        w: d.boundingBox.width, h: d.boundingBox.height,
      })));
    // Detekcje → trwałe obiekty (ten sam obiekt = ten sam numer).
    const r = objects.update(dets, camNow(), now);
    for (const t of r.confirmed) linkTrack(t);
    S.detAt = now;
    queueEmbeddings(now);
  } catch (e) {
    console.warn('detekcja obiektów:', e);
    if (S.objDelegate === 'GPU') fallbackToCpu('objects'); else S.objects = null;
  }
  S.objMs = performance.now() - t0;
  S.nextObjAt = now + C.nextDetectInterval(S.objMs);
}

/**
 * Wybiera ślady, którym warto policzyć wygląd (najwyżej 2 na detekcję, żeby nie przycinać):
 * osoby bez kilku próbek, rzeczy bez żadnej, potem osoby z najstarszą próbką.
 */
function queueEmbeddings(now) {
  if (!S.embedder) return;
  const seen = objects.tracks.filter((t) => t.lastSeen === now && t.det && t.det.w >= 28 && t.det.h >= 28);
  // najpierw te bez żadnej próbki (osoby przed rzeczami), potem osoby z 1–2 próbkami, potem stare próbki osób
  const prio = (t) => (t.embN === 0 ? (t.label === 'person' ? 0 : 1)
    : t.label !== 'person' ? 9 : t.embN < 3 ? 2 : now - t.embAt > 4000 ? 3 : 9);
  S.embedQueue = seen.filter((t) => prio(t) < 9).sort((a, b) => prio(a) - prio(b)).slice(0, 2).map((t) => t.id);
}

const cropCanvas = document.createElement('canvas');
cropCanvas.width = cropCanvas.height = 224;
const cropCtx = cropCanvas.getContext('2d', { willReadFrequently: true });

/** Liczy wygląd jednego śladu z bieżącej klatki. Zwraca true, gdy się udało. */
function embedTrack(t, now) {
  if (!S.embedder || !t) return false;
  const F = frame();
  const b = C.trackBox(t, S.yaw ?? 0, S.pitch, F.w, F.h); // gdzie obiekt jest TERAZ w obrazie
  if (!b) return false;
  const pad = 0.06;
  const x0 = Math.max(0, b.x - b.w * pad), y0 = Math.max(0, b.y - b.h * pad);
  const x1 = Math.min(F.w, b.x + b.w * (1 + pad)), y1 = Math.min(F.h, b.y + b.h * (1 + pad));
  if (x1 - x0 < 20 || y1 - y0 < 20) return false;
  const t0 = performance.now();
  try {
    cropCtx.drawImage(el.video, x0, y0, x1 - x0, y1 - y0, 0, 0, 224, 224);
    const res = S.embedder.embed(cropCanvas);
    const emb = res.embeddings?.[0]?.floatEmbedding;
    if (!emb?.length) return false;
    const r = objects.setEmbedding(t, emb, now);
    if (r.reid) console.log('[ślad] rozpoznany ponownie', t.label, t.num, r.sim.toFixed(2));
    linkTrack(t);
  } catch (e) {
    console.warn('wygląd:', e);
    return false;
  } finally {
    const ms = performance.now() - t0;
    S.embMs = S.embMs ? S.embMs * 0.8 + ms * 0.2 : ms;
  }
  return true;
}

function runEmbed(now) {
  const id = S.embedQueue.shift();
  embedTrack(objects.tracks.find((t) => t.id === id), now);
}

/** Łączy ślad z tym, co znamy: osobę z zapamiętanym imieniem, rzecz z pinezką. */
function linkTrack(t) {
  if (t.label === 'person') {
    if (t.emb) {
      const m = C.identifyPerson(t.emb, peopleVecs);
      if (m && m.person.id !== t.personId) { t.personId = m.person.id; t.name = m.person.name; }
    }
    return;
  }
  const pin = C.matchPinForTrack(t, C.currentRoom(store).pins, pinVec);
  t.pinId = pin ? pin.id : null;
}

function runHand() {
  const t0 = performance.now();
  try {
    S.handTs = nextTs(S.handTs);
    const res = S.hand.recognizeForVideo(el.video, S.handTs);
    S.landmarks = res.landmarks?.[0] || null;
    const top = res.gestures?.[0]?.[0];
    S.mlGesture = S.landmarks ? (top ? { name: top.categoryName, score: top.score } : null) : null;
  } catch (e) {
    console.warn('detekcja dłoni:', e);
    S.landmarks = null;
    S.mlGesture = null;
    if (S.handDelegate === 'GPU') fallbackToCpu('hand'); else S.hand = null;
  }
  const ms = performance.now() - t0;
  // Pierwsze wywołania są wolne (rozgrzewka modelu) — nie psujemy nimi średniej.
  S.handRuns = (S.handRuns || 0) + 1;
  if (S.handRuns > 3) S.handAvgMs = S.handAvgMs ? S.handAvgMs * 0.9 + ms * 0.1 : ms;
  // Gest liczymy tylko przy świeżym wyniku (nie w każdej klatce ekranu).
  const F = frame();
  const g = tracker.update(S.landmarks, F.w, F.h, S.mlGesture);
  S.gesture = { ...g, pinchStart: S.gesture.pinchStart || g.pinchStart };
}

// ---------------------------------------------------------------------------
// Pętla główna
// ---------------------------------------------------------------------------

function resize() {
  S.W = window.innerWidth;
  S.H = window.innerHeight;
  S.dpr = Math.min(2, window.devicePixelRatio || 1);
  el.hud.width = Math.round(S.W * S.dpr);
  el.hud.height = Math.round(S.H * S.dpr);
  const cs = getComputedStyle($('safe'));
  S.sat = parseFloat(cs.paddingTop) || 0;
  S.sab = parseFloat(cs.paddingBottom) || 0;
}
window.addEventListener('resize', resize);

/** Wymiary klatki wideo (prawdziwe — w pionie bywają zamienione), a bez kamery: ekran. */
function frame() {
  const vw = el.video.videoWidth, vh = el.video.videoHeight;
  return vw && vh ? { w: vw, h: vh } : { w: S.W, h: S.H };
}

function loop(now) {
  requestAnimationFrame(loop);
  const v = el.video;
  const ready = v.readyState >= 2 && v.videoWidth > 0;

  // Nowa klatka wideo? Na zmianę: detekcja obiektów (rzadko) albo dłoń (często).
  if (ready && v.currentTime !== S.lastVideoTime) {
    S.lastVideoTime = v.currentTime;
    S.frameNo++;
    if (S.objects && now >= S.nextObjAt) {
      runObjects(now);
    } else if (S.embedQueue.length && S.frameNo % 2 === 0) {
      runEmbed(now); // wygląd: między detekcjami, po jednym wycinku na klatkę
    } else if (S.hand && S.frameNo % C.handFrameStride(S.handAvgMs) === 0) {
      runHand();
    }
  }
  if (!S.hand && S.landmarks) { S.landmarks = null; tracker.reset(); S.gesture = { pose: 'none', fresh: false, cursor: null, pinchStart: false }; }

  const view = buildView(now);
  handleGestures(view, now);
  draw(view, now);

  if (S.frameNo % 15 === 0) {
    el.perf.textContent = (S.objects || S.hand)
      ? `obj ${Math.round(S.objMs)}ms ${S.objDelegate.toLowerCase()} · dłoń ${Math.round(S.handAvgMs)}ms ${S.handDelegate.toLowerCase()}`
        + (S.embedder ? ` · wygląd ${Math.round(S.embMs)}ms` : '') + ` · ślady ${objects.confirmed.length}`
      : '';
  }
  // Stan mikrofonu: uzbrojony po słowie "Monday".
  if (S.rec && !S.voiceBlocked) setMic(performance.now() < S.armedUntil ? 'armed' : 'on');
}

/**
 * Wszystko, co trzeba wiedzieć do rysowania i dotyku w tej klatce:
 * przeliczenie wideo↔ekran, ramki obiektów w px ekranu, pinezki na ekranie, kursor.
 */
function buildView(now) {
  const F = frame();
  const T = C.coverTransform(F.w, F.h, S.W, S.H);
  const fp = C.focalPx(F.w, F.h);
  const yaw = S.yaw ?? 0;

  // Obiekty (trwałe ślady) → ekran. Ślad żyje w kierunkach świata, więc po obrocie
  // telefonu ramka zostaje na obiekcie, a nie na starym miejscu obrazu.
  const dets = [];
  for (const t of objects.tracks) {
    if (!t.confirmed || now - t.lastSeen > C.TRACK.SHOW_MS) continue;
    const b = C.trackBox(t, yaw, S.pitch, F.w, F.h);
    if (!b) continue;
    const p = C.videoToScreen(T, b.x, b.y);
    const pin = t.pinId ? C.getPin(store, t.pinId)?.pin : null;
    if (t.pinId && !pin) t.pinId = null; // pinezka usunięta
    dets.push({
      track: t, label: t.label, name: C.trackName(t, pin?.name), pin,
      x: b.x, y: b.y, w: b.w, h: b.h, vx: b.x, vy: b.y,
      sx: p.x, sy: p.y, sw: b.w * T.s, sh: b.h * T.s,
    });
  }

  // Pinezki bieżącego pokoju → ekran (albo strzałka przy krawędzi).
  const room = C.currentRoom(store);
  const pins = room.pins.map((pin) => {
    const pr = C.projectDirection(pin.bearing, pin.elev, yaw, S.pitch, F.w, F.h);
    let sx = null, sy = null, onScreen = false;
    if (!pr.behind) {
      const p = C.videoToScreen(T, pr.x, pr.y);
      sx = p.x; sy = p.y;
      onScreen = sx >= 0 && sx <= S.W && sy >= 0 && sy <= S.H;
    }
    return { pin, sx, sy, onScreen, dirAngle: pr.dirAngle };
  });

  // Kursor: dłoń, a bez dłoni — środek ekranu (celownik).
  const g = S.gesture;
  const cursor = g.cursor ? C.videoToScreen(T, g.cursor.x * F.w, g.cursor.y * F.h) : null;
  const pointer = cursor || { x: S.W / 2, y: S.H / 2 };

  return { F, T, fp, yaw, dets, pins, room, cursor, pointer, hand: !!cursor };
}

// Ramki w pikselach ekranu, z odnośnikiem do oryginału (który ma piksele wideo).
const screenBoxes = (view) => view.dets.map((d) => ({ x: d.sx, y: d.sy, w: d.sw, h: d.sh, ref: d }));
const detAtScreen = (view, x, y, pad = 6) => C.detectionAt(screenBoxes(view), x, y, pad)?.ref || null;
const detNearScreen = (view, x, y, r) => C.nearestDetection(screenBoxes(view), x, y, r)?.ref || null;

function pinAtScreen(view, x, y, r = PIN_HIT_PX) {
  let best = null, bestD = r;
  for (const p of view.pins) {
    if (!p.onScreen) continue;
    const d = Math.hypot(p.sx - x, p.sy - y);
    if (d <= bestD) { best = p.pin; bestD = d; }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Gesty
// ---------------------------------------------------------------------------

function handleGestures(view, now) {
  const g = S.gesture;
  if (!view.hand) {
    g.pinchStart = false;
    S.hold = actions.update(null, now).hold;
    return;
  }

  // Szczypnięcie: zapisz obiekt pod kursorem (albo pokaż pinezkę).
  if (g.pinchStart) {
    g.pinchStart = false; // zużyte
    const pin = pinAtScreen(view, view.cursor.x, view.cursor.y);
    const det = detAtScreen(view, view.cursor.x, view.cursor.y);
    if (det) savePinFromDet(view, det);
    else if (pin) selectPin(pin);
    else caption('tu nic nie widzę', { ms: 1500 });
  }

  // 👎 usuwa pinezkę pod kursorem albo tę z otwartej karty.
  const target = g.pose === 'thumbDown'
    ? pinAtScreen(view, view.cursor.x, view.cursor.y, PIN_HIT_PX * 1.6) || (cardOpen() ? selectedPin() : null)
    : null;
  const r = actions.update(g, now, {
    deleteKey: target ? 'del:' + target.id : null,
    confirmPending: now < S.wipePendingUntil,
  });
  S.hold = r.hold;
  if (r.fire === 'map') toggleMap();
  else if (r.fire === 'delete' && target) { deletePin(target, view); say(`Usunięto: ${target.name}.`, 'red'); }
  else if (r.fire === 'confirm') { S.wipePendingUntil = 0; wipeAll(); }
}

const cardOpen = () => el.card.classList.contains('show') && !!S.selectedPinId;

// ---------------------------------------------------------------------------
// Akcje na pinezkach
// ---------------------------------------------------------------------------

function savePinFromDet(view, det, name) {
  const t = det.track;
  const { bearing, elev } = t ? { bearing: t.bearing, elev: t.elev }
    : C.pixelToAngles(det.vx + det.w / 2, det.vy + det.h / 2, view.yaw, S.pitch, view.F.w, view.F.h);
  const room = C.currentRoom(store);
  // Ten obiekt ma już pinezkę? (ślad już z nią połączony albo ta sama klasa w tym samym kierunku)
  const dup = (det.pin && room.pins.includes(det.pin) ? det.pin : null) || C.findNearbyPin(room.pins, bearing, elev, det.label);
  if (dup && !name) {
    selectPin(dup);
    caption(`już zapisane: ${dup.name}`, { ms: 2000 });
    return dup;
  }
  const dist = C.estimateDistance(det.label, det.w, det.h, view.F.w, view.F.h);
  if (t && !t.emb) embedTrack(t, performance.now()); // wygląd zapisujemy razem z pinezką
  const pin = C.addPin(store, { label: det.label, name, bearing, elev, dist });
  if (t?.emb) pin.emb = C.packEmbedding(t.emb); // wygląd: pozwala odróżnić ten kubek od innego obok
  if (t) t.pinId = pin.id;
  S.selectedPinId = pin.id;
  saveState();
  S.fx.push({ kind: 'save', x: det.sx + det.sw / 2, y: det.sy + det.sh / 2, t: performance.now() });
  caption(`zapisano: ${pin.name} · ${C.fmtDist(dist)}`, { ms: 2500, tone: 'amber' });
  return pin;
}

/** Zapis bez obiektu (np. głosem, gdy nic nie rozpoznano): sam kierunek. */
function savePinAtPoint(view, sx, sy, name) {
  const p = C.screenToVideo(view.T, sx, sy);
  const { bearing, elev } = C.pixelToAngles(p.x, p.y, view.yaw, S.pitch, view.F.w, view.F.h);
  const pin = C.addPin(store, { label: null, name: name || 'punkt', bearing, elev, dist: C.DIST.UNKNOWN_M });
  S.selectedPinId = pin.id;
  saveState();
  S.fx.push({ kind: 'save', x: sx, y: sy, t: performance.now() });
  return pin;
}

function selectPin(pin) {
  S.selectedPinId = pin.id;
  const found = C.getPin(store, pin.id);
  if (found) showCard(found.pin, found.room);
}

function deletePin(pin, view) {
  const pv = view?.pins.find((p) => p.pin.id === pin.id);
  if (pv?.onScreen) S.fx.push({ kind: 'del', x: pv.sx, y: pv.sy, t: performance.now() });
  C.removePin(store, pin.id);
  if (S.selectedPinId === pin.id) S.selectedPinId = null;
  saveState();
  caption(`usunięto: ${pin.name}`, { ms: 2500, tone: 'red' });
}

function selectedPin() {
  const room = C.currentRoom(store);
  return room.pins.find((p) => p.id === S.selectedPinId) || room.pins[room.pins.length - 1] || null;
}

/**
 * Reset: usuwa wszystkie pokoje i pinezki (pamięć przeglądarki też) i przeładowuje stronę.
 * Po przeładowaniu Monday startuje sam (bez ekranu "dotknij"), bo zgody już są.
 */
function wipeAll() {
  try { localStorage.removeItem(STORE_KEY); } catch (e) { /* bez pamięci nie ma czego czyścić */ }
  try { sessionStorage.setItem(AUTOSTART_KEY, '1'); } catch (e) { /* wtedy po prostu pokaże się "dotknij" */ }
  store = C.createState();
  objects.reset();
  refreshPeople();
  say('Reset. Wszystko usunięte.', 'red');
  S.reloading = true; // nic już nie zapisujemy
  setTimeout(() => location.reload(), 1600); // chwila na wypowiedzenie komunikatu
}

function toggleMap(show = !S.mapBig) {
  S.mapBig = show;
}

// ---------------------------------------------------------------------------
// Dotyk (do testów bez dłoni)
// ---------------------------------------------------------------------------

let lastView = null;

el.hud.addEventListener('click', (e) => {
  if (!S.started || !lastView) return;
  if (S.needOrientPermission && !S.gotAnyOrientation) {
    // Dotknięcie to "gest", więc teraz wolno poprosić o zgodę na czujniki. Dotyk działa dalej normalnie.
    S.needOrientPermission = false;
    DeviceOrientationEvent.requestPermission()
      .then((r) => { if (r === 'denied') caption('Brak zgody na czujniki ruchu', { ms: 6000, important: true }); })
      .catch(() => {});
  }
  if (S.rec?.vosk && S.rec.ac.state === 'suspended') S.rec.ac.resume().catch(() => {}); // start bez dotknięcia (po resecie)
  const view = lastView;
  const x = e.clientX, y = e.clientY;

  // Kropka mikrofonu (prawy górny róg): przełącza silnik mowy lokalny ↔ Google.
  if (x > S.W - 44 && y < S.sat + 44) {
    setVoiceEngine(voiceEngine() === 'local' ? 'google' : 'local');
    return;
  }

  if (S.mapBig) {
    const hit = mapPinAt(x, y);
    if (hit) selectPin(hit); else toggleMap(false);
    return;
  }
  const mini = miniMapGeom();
  if (Math.hypot(x - mini.cx, y - mini.cy) <= mini.r + 10) { toggleMap(true); return; }

  const pin = pinAtScreen(view, x, y);
  if (pin) { selectPin(pin); return; }
  const det = detAtScreen(view, x, y);
  if (det) { savePinFromDet(view, det); return; }
  caption('tu nic nie widzę', { ms: 1200 });
});

// Klawiatura — tylko do testów na komputerze (brak czujników).
window.addEventListener('keydown', (e) => {
  const step = e.shiftKey ? 15 : 5;
  if (e.key === 'ArrowLeft') S.yaw = C.wrap360((S.yaw ?? 0) - step);
  else if (e.key === 'ArrowRight') S.yaw = C.wrap360((S.yaw ?? 0) + step);
  else if (e.key === 'ArrowUp') S.pitch = C.clamp(S.pitch + step, -85, 85);
  else if (e.key === 'ArrowDown') S.pitch = C.clamp(S.pitch - step, -85, 85);
  else if (e.key === 'm') toggleMap();
});

// ---------------------------------------------------------------------------
// Głos
// ---------------------------------------------------------------------------

// Dwa silniki rozpoznawania mowy (domyślnie Google):
//  'local'  — Vosk: polski model w przeglądarce/aplikacji (WebAssembly). Nic nie wychodzi z telefonu, działa bez sieci.
//  'google' — Web Speech API (strona) albo systemowy SpeechRecognizer (APK): lepiej rozumie, ale dźwięk idzie do Google.
// Przełączanie: dotknij kropki mikrofonu albo "Monday, mowa Google" / "Monday, mowa lokalna".
const VOICE_KEY = 'monday.voice2'; // nowy klucz: wszyscy wracają na Google, potem liczy się własny wybór
const VOSK_VERSION = '0.0.8';
const VOSK_JS = [
  { src: './vendor/vosk.js', onlyNative: true },
  { src: `https://cdn.jsdelivr.net/npm/vosk-browser@${VOSK_VERSION}/dist/vosk.js` },
];
const VOSK_MODEL = './models/vosk-model-small-pl.tar.gz'; // vosk-model-small-pl-0.22, spakowany jako model/…
const VOSK_CACHE = 'monday-vosk-v1';

function voiceEngine() {
  if (S.voiceEngine) return S.voiceEngine;
  try { S.voiceEngine = localStorage.getItem(VOICE_KEY) === 'local' ? 'local' : 'google'; } catch (e) { S.voiceEngine = 'google'; }
  return S.voiceEngine;
}

function startVoice() {
  if (S.voiceBlocked) return;
  pickVoice();
  try { speechSynthesis.onvoiceschanged = pickVoice; } catch (e) { /* brak */ }
  if (voiceEngine() === 'local') {
    startLocalVoice().catch((e) => {
      console.warn('Vosk:', e);
      stopVoice();
      if (S.voiceBlocked) return;
      caption('Lokalne rozpoznawanie mowy nie ruszyło — na razie Google', { ms: 6000, important: true });
      startGoogleVoice();
    });
  } else {
    startGoogleVoice();
  }
}

/** Zatrzymuje bieżący silnik (zwalnia mikrofon). */
function stopVoice() {
  clearTimeout(restartTimer);
  const r = S.rec;
  S.rec = null;
  if (!r) return;
  try {
    if (r.vosk) r.stop();
    else if (r.native) NATIVE.stopListening();
    else { r.onend = null; r.abort(); }
  } catch (e) { /* już zatrzymany */ }
}

function setVoiceEngine(engine) {
  S.voiceEngine = engine;
  try { localStorage.setItem(VOICE_KEY, engine); } catch (e) { /* zapamięta tylko do zamknięcia */ }
  stopVoice();
  if (engine === 'google' && voskModel) { try { voskModel.terminate(); } catch (e) { /* ignoruj */ } voskModel = null; } // zwalnia ~150 MB
  S.voiceBlocked = false;
  startVoice();
  say(engine === 'local' ? 'Mowa lokalna, bez internetu.' : 'Mowa przez Google.');
}

// ---- Vosk (lokalnie) ----

let voskModel = null;
let voskLoading = null;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => { s.remove(); reject(new Error('nie wczytano ' + src)); };
    document.head.appendChild(s);
  });
}

async function loadVoskLib() {
  if (window.Vosk) return;
  let err;
  for (const v of VOSK_JS) {
    if (v.onlyNative && !window.Capacitor) continue;
    try { await loadScript(v.src); if (window.Vosk) return; } catch (e) { err = e; }
  }
  throw err || new Error('brak Vosk');
}

/**
 * Model (~53 MB) pobieramy raz: strona trzyma go w pamięci podręcznej przeglądarki (Cache API),
 * aplikacja ma go w środku. Zwraca adres, z którego Vosk go wczyta.
 */
async function voskModelUrl() {
  const url = new URL(VOSK_MODEL, location.href).href;
  if (window.Capacitor) return url;
  let cache = null;
  try {
    cache = await caches.open(VOSK_CACHE);
    const hit = await cache.match(url);
    if (hit) return URL.createObjectURL(await hit.blob());
  } catch (e) { cache = null; }
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`model mowy: HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 53e6;
  const reader = res.body.getReader();
  const parts = [];
  let got = 0, shown = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    if (performance.now() - shown > 400) {
      shown = performance.now();
      caption(`pobieram model mowy (tylko raz)… ${Math.min(99, Math.round((got / total) * 100))}%`, { ms: 3000 });
    }
  }
  const blob = new Blob(parts, { type: 'application/gzip' });
  try { await cache?.put(url, new Response(blob)); } catch (e) { /* brak miejsca — pobierze następnym razem */ }
  return URL.createObjectURL(blob);
}

async function startLocalVoice() {
  if (!voskModel) {
    voskLoading ??= (async () => {
      await loadVoskLib();
      const url = await voskModelUrl();
      caption('uruchamiam rozpoznawanie mowy…', { ms: 8000 });
      voskModel = await window.Vosk.createModel(url, -1);
    })().finally(() => { voskLoading = null; });
    await voskLoading;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
  } catch (e) {
    S.voiceBlocked = true;
    setMic('off');
    caption('Brak zgody na mikrofon — działa tylko dotyk i gesty', { ms: 7000, important: true });
    throw e;
  }
  // 16 kHz wystarcza modelowi i mniej obciąża telefon; gdy przeglądarka nie umie — domyślna częstotliwość.
  let ac, src;
  try {
    ac = new AudioContext({ sampleRate: 16000 });
    src = ac.createMediaStreamSource(stream);
  } catch (e) {
    try { ac?.close(); } catch (e2) { /* ignoruj */ }
    ac = new AudioContext();
    src = ac.createMediaStreamSource(stream);
  }
  const rec = new voskModel.KaldiRecognizer(ac.sampleRate);
  rec.on('result', (m) => {
    const text = m.result?.text;
    if (text) onSpeech([text]);
  });
  const node = ac.createScriptProcessor(4096, 1, 1);
  node.onaudioprocess = (e) => {
    if (performance.now() < S.speakingUntil) return; // gdy Monday mówi, nie słuchamy (i oszczędzamy baterię)
    try { rec.acceptWaveform(e.inputBuffer); } catch (err) { /* pojedyncza paczka dźwięku */ }
  };
  src.connect(node);
  node.connect(ac.destination); // bez tego przeglądarka nie wywołuje onaudioprocess (wyjście jest ciche)
  if (ac.state === 'suspended') ac.resume().catch(() => {}); // po resecie (bez dotknięcia) ruszy przy pierwszym dotyku
  S.rec = {
    vosk: true, ac,
    stop() {
      try { node.disconnect(); src.disconnect(); } catch (e) { /* ignoruj */ }
      stream.getTracks().forEach((t) => t.stop());
      ac.close().catch(() => {});
      try { rec.remove(); } catch (e) { /* ignoruj */ }
    },
  };
  setMic('on');
  caption('mowa lokalna · powiedz „Monday, pomoc”', { ms: 3000 });
}

// ---- Google ----

function startGoogleVoice() {
  if (NATIVE) return startNativeVoice();
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    setMic('off');
    caption('Ta przeglądarka nie ma mowy Google — dotknij kropki mikrofonu, żeby włączyć mowę lokalną', { ms: 7000, important: true });
    return;
  }
  if (S.voiceBlocked) return;

  const rec = new SR();
  rec.lang = C.VOICE.LANG;
  rec.continuous = true;
  rec.interimResults = false;
  rec.maxAlternatives = 3;
  rec.onresult = (e) => {
    S.restartDelay = 300;
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (!r.isFinal) continue;
      const texts = Array.from(r, (a) => a.transcript);
      onSpeech(texts);
    }
  };
  rec.onerror = (e) => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
      S.voiceBlocked = true;
      setMic('off');
      caption('Brak zgody na rozpoznawanie mowy', { ms: 5000, important: true });
    } else if (e.error === 'network') {
      caption('Rozpoznawanie mowy Google potrzebuje sieci', { ms: 4000, important: true });
      S.restartDelay = Math.min(5000, S.restartDelay * 2);
    } else if (e.error !== 'no-speech' && e.error !== 'aborted') {
      S.restartDelay = Math.min(5000, S.restartDelay * 2);
    }
  };
  // Przeglądarka sama kończy nasłuch co jakiś czas — wtedy startujemy od nowa.
  rec.onend = () => restartVoiceSoon();
  S.rec = rec;
  try { rec.start(); setMic('on'); } catch (e) { /* już działa */ }
}

let nativeListeners = false;
function addNativeListeners() {
  if (nativeListeners || !NATIVE) return;
  nativeListeners = true;
  NATIVE.addListener('ttsDone', () => (S.speakingUntil = performance.now() + 350));
  NATIVE.addListener('speech', (e) => { if (S.rec?.native) onSpeech(e.texts || []); });
  NATIVE.addListener('speechError', (e) => {
    if (!S.rec?.native) return;
    if (e.error === 'not-allowed') {
      S.voiceBlocked = true;
      setMic('off');
      caption('Brak zgody na mikrofon — działa tylko dotyk i gesty', { ms: 6000, important: true });
    } else if (e.error === 'network') {
      caption('Mowa Google potrzebuje sieci — albo przełącz na lokalną (dotknij kropki mikrofonu)', { ms: 5000, important: true });
    } else if (e.error === 'unavailable') {
      setMic('off');
      caption('Brak usługi rozpoznawania mowy Google w telefonie', { ms: 7000, important: true });
    } else if (e.error === 'language') {
      caption('Rozpoznawanie mowy Google nie ma języka polskiego', { ms: 6000, important: true });
    }
  });
}
addNativeListeners(); // synteza mowy w APK zawsze idzie przez wtyczkę

/** Android: rozpoznawanie mowy systemu (SpeechRecognizer → usługa Google) przez naszą wtyczkę. */
function startNativeVoice() {
  if (S.voiceBlocked) return;
  S.rec = { native: true };
  NATIVE.startListening({ lang: C.VOICE.LANG, muteBeep: true })
    .then(() => setMic('on'))
    .catch((e) => { S.rec = null; setMic('off'); caption(`Mowa Google niedostępna (${e?.message || e})`, { ms: 6000, important: true }); });
}

let restartTimer = 0;
function restartVoiceSoon() {
  if (!S.rec || S.rec.native || S.rec.vosk || S.voiceBlocked || document.hidden) return; // te wznawiają się same
  clearTimeout(restartTimer);
  restartTimer = setTimeout(() => {
    try { S.rec.start(); } catch (e) { /* już działa */ }
  }, S.restartDelay);
}

function onSpeech(texts) {
  console.log('[mowa]', texts); // podgląd przez chrome://inspect — przydaje się do strojenia WAKE_WORDS
  if (performance.now() < S.speakingUntil) return; // to my mówimy
  const armed = performance.now() < S.armedUntil;
  const { wake, command } = C.pickAlternative(texts, armed);
  if (!wake && !armed) return;
  if (!command) {
    S.armedUntil = performance.now() + C.VOICE.ARM_MS;
    caption('słucham…', { ms: C.VOICE.ARM_MS, tone: 'amber' });
    return;
  }
  S.armedUntil = 0;
  exec(command);
}

const HELP = 'Powiedz: Monday, zapisz kubek. Albo: nazwij, notatka, co to, gdzie jest, to jest Ania, kto to, pokój, pokaż mapę, usuń, lista, reset, mowa Google albo mowa lokalna.';
const ASK_ARG = {
  where: 'Czego szukasz?', room: 'Jaki pokój?', rename: 'Jak nazwać?', note: 'Jaka notatka?',
  person: 'Jak ta osoba ma na imię?', forget: 'Kogo zapomnieć?',
};

/** Osoba, o którą chodzi: pod kursorem, najbliżej kursora, a gdy w kadrze jest jedna — ta. */
function personInFocus(view) {
  const people = view.dets.filter((d) => d.label === 'person');
  if (!people.length) return null;
  const { x, y } = view.pointer;
  const boxes = people.map((d) => ({ x: d.sx, y: d.sy, w: d.sw, h: d.sh, ref: d }));
  return C.detectionAt(boxes, x, y, 6)?.ref || C.nearestDetection(boxes, x, y, Math.max(S.W, S.H))?.ref || null;
}

/** Wykonuje rozpoznaną komendę głosową. */
function exec(cmd) {
  const view = lastView;
  if (!view) return;
  if (cmd.missingArg) { say(ASK_ARG[cmd.type] || 'Powtórz, proszę.'); S.armedUntil = performance.now() + C.VOICE.ARM_MS; return; }

  // Czekamy na potwierdzenie resetu? "tak" (albo powtórzone "reset") = reset, cokolwiek innego = anuluj.
  if (performance.now() < S.wipePendingUntil) {
    S.wipePendingUntil = 0;
    if (cmd.type === 'confirm' || cmd.type === 'wipe') return wipeAll();
    say('Anulowano, dane zostają.');
    if (cmd.type === 'cancel' || cmd.type === 'unknown') return;
  }

  switch (cmd.type) {
    case 'save': {
      const { x, y } = view.pointer;
      const det = detAtScreen(view, x, y) || detNearScreen(view, x, y, Math.min(S.W, S.H) * 0.25);
      if (det) {
        const pin = savePinFromDet(view, det, cmd.arg);
        say(`Zapisano: ${pin.name}, ${C.distancePhrase(pin.dist)}.`);
      } else {
        const pin = savePinAtPoint(view, x, y, cmd.arg);
        say(`Zapisano punkt: ${pin.name}.`);
      }
      break;
    }
    case 'rename': {
      const pin = selectedPin();
      if (!pin) return say('Nie ma czego nazwać.');
      pin.name = cmd.arg;
      saveState();
      say(`Nazwa: ${pin.name}.`);
      break;
    }
    case 'note': {
      const pin = selectedPin();
      if (!pin) return say('Najpierw zapisz coś.');
      pin.note = cmd.arg;
      saveState();
      showCard(pin, C.currentRoom(store));
      say('Notatka dodana.');
      break;
    }
    case 'what': {
      const { x, y } = view.pointer;
      const pin = pinAtScreen(view, x, y, PIN_HIT_PX * 1.5);
      const det = detAtScreen(view, x, y);
      if (pin) {
        selectPin(pin);
        say(`To ${pin.name}${pin.note ? '. ' + pin.note : ''}.`);
      } else if (det) {
        const d = C.estimateDistance(det.label, det.w, det.h, view.F.w, view.F.h);
        say(`To ${det.name}, ${C.distancePhrase(d)}.`);
      } else {
        // Nic pod celownikiem — mówimy, co jest w kadrze (osoby najpierw).
        const names = [...view.dets].sort((a, b) => (b.label === 'person') - (a.label === 'person')).map((d) => d.name);
        say(C.sceneSummary(names));
      }
      break;
    }
    case 'who': {
      const d = personInFocus(view);
      if (!d) return say('Nie widzę tu nikogo.');
      if (d.track.name) return say(`To ${d.track.name}.`);
      if (!S.embedder) return say('To osoba, ale rozpoznawanie wyglądu nie działa.');
      say(`Nie znam tej osoby. Powiedz: Monday, to jest, i imię.`);
      break;
    }
    case 'person': {
      const d = personInFocus(view);
      if (!d) return say('Nie widzę tu nikogo.');
      if (!S.embedder) return say('Rozpoznawanie wyglądu nie działa, nie zapamiętam.');
      // Świeża próbka wyglądu z tej klatki (poprzednia mogła być sprzed chwili).
      if (!embedTrack(d.track, performance.now()) && !d.track.emb) return say('Nie widzę tej osoby wyraźnie. Spróbuj jeszcze raz.');
      const existed = !!C.findPerson(store, cmd.arg);
      const person = C.addPersonSample(store, cmd.arg, C.packEmbedding(d.track.emb));
      d.track.personId = person.id;
      d.track.name = person.name;
      saveState();
      refreshPeople();
      say(existed ? `${person.name}: zapamiętałem kolejne ujęcie (${person.embs.length}).` : `Zapamiętam: ${person.name}. Powtórz to z innej strony, będę lepiej rozpoznawać.`);
      break;
    }
    case 'forget': {
      const person = C.findPerson(store, cmd.arg);
      if (!person) return say(`Nie znam: ${cmd.arg}.`);
      store.people = store.people.filter((p) => p !== person);
      for (const t of objects.tracks) if (t.personId === person.id) { t.personId = null; t.name = null; }
      saveState();
      refreshPeople();
      say(`Zapomniałem: ${person.name}.`);
      break;
    }
    case 'where': {
      const hits = C.findPins(store, cmd.arg);
      if (!hits.length) return say(`Nie znam: ${cmd.arg}.`);
      const best = hits.find((h) => h.here && h.score === hits[0].score) || hits[0];
      if (!best.here) return say(`${best.pin.name} jest w innym pokoju: ${best.room.name}.`);
      S.highlightId = best.pin.id;
      S.highlightUntil = performance.now() + 8000;
      S.selectedPinId = best.pin.id;
      say(C.whereAnswer(best.pin, S.yaw));
      break;
    }
    case 'room': {
      const { room, created } = C.switchRoom(store, cmd.arg);
      S.selectedPinId = null;
      objects.reset(); // obiekty z poprzedniego pokoju nas nie obchodzą
      saveState();
      say(created ? `Nowy pokój: ${room.name}.` : `${room.name}: pinezek ${room.pins.length}.`);
      break;
    }
    case 'mapShow': toggleMap(true); caption('mapa', { ms: 1200 }); break;
    case 'mapHide': toggleMap(false); caption('mapa ukryta', { ms: 1200 }); break;
    case 'delete': {
      let pin = null;
      if (cmd.arg) {
        const hit = C.findPins(store, cmd.arg).find((h) => h.here);
        pin = hit?.pin;
        if (!pin) return say(`Nie ma tu: ${cmd.arg}.`);
      } else {
        pin = pinAtScreen(view, view.pointer.x, view.pointer.y, PIN_HIT_PX * 1.5) || selectedPin();
      }
      if (!pin) return say('Nie ma czego usunąć.');
      deletePin(pin, view);
      say(`Usunięto: ${pin.name}.`, 'red');
      break;
    }
    case 'list': {
      const room = C.currentRoom(store);
      const names = room.pins.map((p) => p.name);
      if (!names.length) return say(`${room.name}: pusto.`);
      const more = names.length > 6 ? ` i ${names.length - 6} innych` : '';
      say(`${room.name}: ${C.joinPl(names.slice(0, 6))}${more}.`);
      break;
    }
    case 'help': say(HELP); break;
    case 'voiceLocal': setVoiceEngine('local'); break;
    case 'voiceGoogle': setVoiceEngine('google'); break;
    case 'wipe': {
      const pins = store.rooms.reduce((n, r) => n + r.pins.length, 0);
      say(`Reset usunie pokoje: ${store.rooms.length}, pinezki: ${pins}. Na pewno? Powiedz: tak.`, 'red');
      // Czekamy na odpowiedź bez słowa "Monday": przez czas mówienia + zwykłe 7 s.
      S.wipePendingUntil = S.armedUntil = S.speakingUntil + C.VOICE.ARM_MS;
      break;
    }
    case 'confirm':
    case 'cancel': say('Nie ma czego potwierdzać.'); break;
    default: say(`Nie rozumiem: ${cmd.text}. Powiedz: pomoc.`); // powtarzamy, co usłyszeliśmy
  }
}

// ---------------------------------------------------------------------------
// Rysowanie
// ---------------------------------------------------------------------------

function draw(view, now) {
  lastView = view;
  const c = ctx;
  c.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
  c.clearRect(0, 0, S.W, S.H);
  c.font = FONT;
  c.lineWidth = 1;
  c.textBaseline = 'middle';

  drawDetections(c, view);
  drawPins(c, view, now);
  drawPointer(c, view);
  drawFx(c, now);
  drawCompass(c, view);
  if (S.mapBig) drawBigMap(c, view);
  else drawMiniMap(c, view);
}

/** Tekst z cienkim ciemnym konturem — czytelny na jasnym tle, bez poświaty. */
function label(c, text, x, y, color, align = 'left') {
  c.textAlign = align;
  c.strokeStyle = 'rgba(12,11,9,0.55)';
  c.lineWidth = 2.5;
  c.lineJoin = 'round';
  c.strokeText(text, x, y);
  c.fillStyle = color;
  c.fillText(text, x, y);
  c.lineWidth = 1;
  c.lineJoin = 'miter';
}

function drawDetections(c, view) {
  const hover = detAtScreen(view, view.pointer.x, view.pointer.y);
  for (const d of view.dets) {
    const on = d === hover;
    const known = !!d.track.name; // rozpoznana osoba: imię widać zawsze (przygaszone)
    c.strokeStyle = on ? COL.amber : COL.bone;
    c.globalAlpha = on ? 1 : 0.55;
    corners(c, d.sx, d.sy, d.sw, d.sh, Math.min(14, d.sw * 0.2, d.sh * 0.2));
    c.globalAlpha = 1;
    // nad ramką, a gdy tam jest kompas — w środku ramki
    const ly = d.sy - 9 < S.sat + 56 ? Math.max(S.sat + 56, d.sy) + 12 : d.sy - 9;
    const text = on ? `${d.name} ${C.fmtDist(C.estimateDistance(d.label, d.w, d.h, view.F.w, view.F.h))}` : known ? d.name : '';
    if (text) {
      const lx = C.clamp(d.sx + 1, 4, S.W - c.measureText(text).width - 6); // nie wychodzi poza ekran
      label(c, text, lx, ly, on ? COL.amber : 'rgba(242,233,216,0.75)');
    }
  }
}

function corners(c, x, y, w, h, k) {
  x = Math.round(x) + 0.5; y = Math.round(y) + 0.5; w = Math.round(w); h = Math.round(h);
  c.beginPath();
  c.moveTo(x, y + k); c.lineTo(x, y); c.lineTo(x + k, y);
  c.moveTo(x + w - k, y); c.lineTo(x + w, y); c.lineTo(x + w, y + k);
  c.moveTo(x + w, y + h - k); c.lineTo(x + w, y + h); c.lineTo(x + w - k, y + h);
  c.moveTo(x + k, y + h); c.lineTo(x, y + h); c.lineTo(x, y + h - k);
  c.stroke();
}

function drawPins(c, view, now) {
  if (S.highlightId && now > S.highlightUntil) S.highlightId = null;
  const fistTarget = S.hold.kind === 'delete' ? S.hold.key?.slice(4) : null;
  const topGap = 52; // pod kompasem
  for (const p of view.pins) {
    const hl = p.pin.id === S.highlightId;
    const sel = p.pin.id === S.selectedPinId;
    const color = p.pin.id === fistTarget ? COL.red : (hl || sel) ? COL.amber : COL.bone;
    if (p.onScreen) {
      // romb + nazwa + odległość
      const x = Math.round(p.sx) + 0.5, y = Math.round(p.sy) + 0.5;
      c.strokeStyle = color;
      c.beginPath();
      c.moveTo(x, y - 5); c.lineTo(x + 5, y); c.lineTo(x, y + 5); c.lineTo(x - 5, y); c.closePath();
      c.stroke();
      c.beginPath(); c.moveTo(x + 5, y); c.lineTo(x + 12, y); c.stroke();
      label(c, p.pin.name, x + 15, y - 1, color);
      label(c, C.fmtDist(p.pin.dist), x + 15, y + 12, 'rgba(242,233,216,0.6)');
      if (hl) {
        const r = 12 + 4 * Math.sin(now / 180);
        c.strokeStyle = COL.amber;
        c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.stroke();
      }
    } else {
      // strzałka przy krawędzi ekranu
      const e = C.edgePoint(p.dirAngle, S.W, S.H - topGap, 18);
      const ex = e.x, ey = e.y + topGap;
      c.save();
      c.translate(ex, ey);
      c.rotate(p.dirAngle);
      c.strokeStyle = color;
      c.globalAlpha = hl || sel ? 1 : 0.7;
      c.beginPath(); c.moveTo(-6, -5); c.lineTo(0, 0); c.lineTo(-6, 5); c.stroke();
      c.restore();
      c.globalAlpha = 1;
      if (hl || sel) {
        const ax = ex - Math.cos(p.dirAngle) * 16, ay = ey - Math.sin(p.dirAngle) * 16;
        label(c, p.pin.name, ax, ay, color, ex > S.W / 2 ? 'right' : 'left');
      }
    }
  }
}

function drawPointer(c, view) {
  const g = S.gesture;
  // Szkielet dłoni — cienko, półprzezroczyście.
  if (S.landmarks) {
    const pts = S.landmarks.map((p) => C.videoToScreen(view.T, p.x * view.F.w, p.y * view.F.h));
    c.strokeStyle = COL.bone;
    c.globalAlpha = 0.35;
    c.beginPath();
    for (const [a, b] of HAND_LINKS) { c.moveTo(pts[a].x, pts[a].y); c.lineTo(pts[b].x, pts[b].y); }
    c.stroke();
    c.globalAlpha = 0.6;
    c.fillStyle = COL.bone;
    for (const i of [4, 8, 12, 16, 20]) c.fillRect(pts[i].x - 1, pts[i].y - 1, 2, 2);
    c.globalAlpha = 1;
  }

  const { x, y } = view.pointer;
  if (view.hand) {
    c.strokeStyle = g.pose === 'pinch' ? COL.amber : COL.bone;
    c.beginPath(); c.arc(x, y, 9, 0, Math.PI * 2); c.stroke();
    if (g.pose === 'pinch') { c.fillStyle = COL.amber; c.beginPath(); c.arc(x, y, 3, 0, Math.PI * 2); c.fill(); }
    if (S.hold.kind) {
      c.strokeStyle = S.hold.kind === 'delete' ? COL.red : COL.amber;
      c.beginPath();
      c.arc(x, y, 16, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * S.hold.progress);
      c.stroke();
    }
    // Podpowiedź pod kursorem: co zaraz się stanie, albo czemu nie.
    const hint = S.hold.kind === 'map' ? 'mapa' : S.hold.kind === 'delete' ? 'usuń' : S.hold.kind === 'confirm' ? 'tak'
      : !g.fresh && (g.pose === 'victory' || g.pose === 'thumbDown' || (g.pose === 'thumbUp' && performance.now() < S.wipePendingUntil)) ? 'opuść i powtórz gest'
      : g.pose === 'thumbDown' ? 'nad pinezkę' : '';
    if (hint) label(c, hint, x, y + 28, S.hold.kind === 'delete' ? COL.red : 'rgba(242,233,216,0.75)', 'center');
  } else {
    // celownik w środku — "kursor" dla komend głosowych
    c.strokeStyle = COL.bone;
    c.globalAlpha = 0.5;
    c.beginPath();
    c.moveTo(x - 10, y); c.lineTo(x - 4, y); c.moveTo(x + 4, y); c.lineTo(x + 10, y);
    c.moveTo(x, y - 10); c.lineTo(x, y - 4); c.moveTo(x, y + 4); c.lineTo(x, y + 10);
    c.stroke();
    c.globalAlpha = 1;
  }
}

function drawFx(c, now) {
  S.fx = S.fx.filter((f) => now - f.t < 600);
  for (const f of S.fx) {
    const k = (now - f.t) / 600;
    c.globalAlpha = 1 - k;
    c.strokeStyle = f.kind === 'del' ? COL.red : COL.amber;
    c.beginPath();
    if (f.kind === 'del') {
      const r = 6 + 10 * k;
      c.moveTo(f.x - r, f.y - r); c.lineTo(f.x + r, f.y + r); c.moveTo(f.x + r, f.y - r); c.lineTo(f.x - r, f.y + r);
    } else {
      c.arc(f.x, f.y, 6 + 24 * k, 0, Math.PI * 2);
    }
    c.stroke();
  }
  c.globalAlpha = 1;
}

/** Pasek kompasu: ±45° wokół kierunku patrzenia, kreski co 5°. */
function drawCompass(c, view) {
  const w = Math.min(300, S.W - 200);
  const x0 = (S.W - w) / 2;
  const top = S.sat + 14;
  const base = top + 14;
  const span = 90;
  const pxPerDeg = w / span;
  const yaw = S.yaw;

  c.strokeStyle = COL.bone;
  c.globalAlpha = 0.5;
  c.beginPath(); c.moveTo(x0, base + 0.5); c.lineTo(x0 + w, base + 0.5); c.stroke();
  c.globalAlpha = 1;

  if (yaw == null) {
    label(c, 'brak kompasu', S.W / 2, base - 7, 'rgba(242,233,216,0.6)', 'center');
    return;
  }
  const names = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' };
  c.beginPath();
  const first = Math.ceil((yaw - span / 2) / 5) * 5;
  for (let a = first; a <= yaw + span / 2; a += 5) {
    const x = Math.round(x0 + (C.angleDiff(a, yaw) + span / 2) * pxPerDeg) + 0.5;
    const deg = C.wrap360(a);
    const len = deg % 45 === 0 ? 7 : deg % 15 === 0 ? 4 : 2;
    c.moveTo(x, base); c.lineTo(x, base - len);
    if (deg % 45 === 0) {
      const t = names[deg] ?? String(deg);
      label(c, t, x, base - 14, names[deg] ? COL.bone : 'rgba(242,233,216,0.55)', 'center');
    }
  }
  c.strokeStyle = COL.bone;
  c.globalAlpha = 0.8;
  c.stroke();
  c.globalAlpha = 1;

  // pinezki na pasku
  for (const p of view.pins) {
    const d = C.angleDiff(p.pin.bearing, yaw);
    if (Math.abs(d) > span / 2) continue;
    const x = x0 + (d + span / 2) * pxPerDeg;
    c.fillStyle = p.pin.id === S.highlightId || p.pin.id === S.selectedPinId ? COL.amber : COL.bone;
    c.fillRect(Math.round(x) - 1, base + 3, 3, 3);
  }

  // wskaźnik kierunku + stopnie
  const cx = Math.round(S.W / 2) + 0.5;
  c.strokeStyle = COL.amber;
  c.beginPath(); c.moveTo(cx, base - 9); c.lineTo(cx, base + 5); c.stroke();
  label(c, `${String(Math.round(yaw) % 360).padStart(3, '0')}°`, cx, base + 15, COL.amber, 'center');
}

function miniMapGeom() {
  return { cx: S.W - MINI_R - 14, cy: S.H - MINI_R - 16 - S.sab, r: MINI_R, range: MINI_RANGE_M };
}

function bigMapGeom(view) {
  const r = Math.min(S.W, S.H) * 0.4;
  const far = Math.max(0, ...view.room.pins.map((p) => C.mapPoint(p, view.yaw).d));
  const range = C.clamp(Math.ceil(far + 0.5), 3, 8);
  return { cx: S.W / 2, cy: S.H / 2 + 10, r, range };
}

/** Wspólne rysowanie mapy: okręgi co 1 m, klin pola widzenia, pinezki. */
function drawMap(c, view, g, big) {
  const k = g.r / g.range;
  c.strokeStyle = COL.bone;
  // okręgi co 1 m
  for (let m = 1; m <= g.range; m++) {
    c.globalAlpha = m === g.range ? 0.6 : 0.25;
    c.beginPath(); c.arc(g.cx, g.cy, m * k, 0, Math.PI * 2); c.stroke();
    if (big) label(c, `${m} m`, g.cx + 3, g.cy - m * k + 7, 'rgba(242,233,216,0.5)');
  }
  c.globalAlpha = 1;

  // klin pola widzenia (część obrazu widoczna na ekranie)
  const visW = S.W / view.T.s;
  const half = Math.atan((visW / 2) / view.fp);
  c.strokeStyle = COL.amber;
  c.globalAlpha = 0.7;
  c.beginPath();
  c.moveTo(g.cx + Math.sin(-half) * g.r, g.cy - Math.cos(-half) * g.r);
  c.lineTo(g.cx, g.cy);
  c.lineTo(g.cx + Math.sin(half) * g.r, g.cy - Math.cos(half) * g.r);
  c.stroke();
  c.globalAlpha = 1;

  // północ na obwodzie
  if (S.yaw != null) {
    const a = -S.yaw * C.DEG;
    label(c, 'N', g.cx + Math.sin(a) * (g.r + 8), g.cy - Math.cos(a) * (g.r + 8), COL.bone, 'center');
  }

  // ja
  c.fillStyle = COL.amber;
  c.fillRect(g.cx - 1.5, g.cy - 1.5, 3, 3);

  // pinezki
  const out = [];
  for (const pin of view.room.pins) {
    const m = C.mapPoint(pin, view.yaw);
    let x = m.x * k, y = m.y * k;
    const len = Math.hypot(x, y);
    if (len > g.r) { x *= g.r / len; y *= g.r / len; } // za daleko → na brzeg
    const px = g.cx + x, py = g.cy + y;
    const on = pin.id === S.highlightId || pin.id === S.selectedPinId;
    c.strokeStyle = on ? COL.amber : COL.bone;
    const s = big ? 4 : 2.5;
    c.strokeRect(Math.round(px - s) + 0.5, Math.round(py - s) + 0.5, s * 2, s * 2);
    if (big) label(c, pin.name, px + 8, py, on ? COL.amber : COL.bone);
    out.push({ pin, x: px, y: py });
  }
  return out;
}

function drawMiniMap(c, view) {
  drawMap(c, view, miniMapGeom(), false);
}

let bigMapHits = [];
function drawBigMap(c, view) {
  c.fillStyle = 'rgba(12,11,9,0.45)';
  c.fillRect(0, 0, S.W, S.H);
  const g = bigMapGeom(view);
  bigMapHits = drawMap(c, view, g, true);
  label(c, `${view.room.name} · przybliżona, z jednego miejsca`, g.cx, g.cy + g.r + 22, 'rgba(242,233,216,0.6)', 'center');
}

function mapPinAt(x, y) {
  let best = null, bestD = 24;
  for (const h of bigMapHits) {
    const d = Math.hypot(h.x - x, h.y - y);
    if (d < bestD) { best = h.pin; bestD = d; }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Do testów z konsoli: monday.say('Monday, gdzie jest kubek')
// ---------------------------------------------------------------------------

window.monday = {
  say: (text) => onSpeech([text]),
  get state() { return store; },
  get view() { return lastView; },
  S,
  objects, // ślady obiektów (do podglądu w konsoli)
};

saveState(); // pokaż nazwę pokoju

// Po resecie strona przeładowuje się sama i od razu startuje (zgody na kamerę i mikrofon już są).
// Jeśli coś się nie uda, zostaje zwykły ekran "dotknij" z opisem problemu.
try {
  if (sessionStorage.getItem(AUTOSTART_KEY)) {
    sessionStorage.removeItem(AUTOSTART_KEY);
    onStartTap('auto').then(() => { if (S.started) caption('reset · zaczynamy od nowa', { ms: 3000, tone: 'red' }); });
  }
} catch (e) { /* brak sessionStorage — zwykły start */ }
