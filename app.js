// app.js — wszystko, co dotyka przeglądarki: kamera, czujniki, modele
// MediaPipe, rysowanie HUD-u, dotyk, mowa. Logika "na liczbach" jest w core.js.

import * as C from './core.js?v=9'; // numer wersji: patrz index.html

// ---------------------------------------------------------------------------
// Ustawienia techniczne
// ---------------------------------------------------------------------------

const MP_VERSION = '1.2.3';
const MP_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`;
const MODEL_HAND = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task';
const MODEL_OBJECTS = 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/latest/efficientdet_lite0.tflite';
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
  vision: null, hand: null, objects: null, handDelegate: '', objDelegate: '',
  handTs: 0, objTs: 0, lastVideoTime: -1, frameNo: 0,
  handAvgMs: 0, objMs: 0, nextObjAt: 0,
  // wyniki
  dets: [], detYaw: 0, detPitch: 0, detAt: 0,
  landmarks: null, gesture: { pose: 'none', cursor: null, pinchStart: false },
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
const openHold = new C.HoldTimer(C.GESTURE.OPEN_HOLD_MS);
const fistHold = new C.HoldTimer(C.GESTURE.FIST_HOLD_MS);

let store = loadState();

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
const IN_APP = /FBAN|FBAV|FB_IAB|Instagram|Line\/|MicroMessenger|; wv\)|GSA\//i.test(navigator.userAgent);

const HINT_OPEN_IN_CHROME = 'Otwórz ten adres w Chrome (nie w podglądzie z Messengera, Gmaila itp.).';
const HINT_UNBLOCK = 'Kamera jest zablokowana dla tej strony. W Chrome: ikonka obok adresu (albo ⋮ → Ustawienia → '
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
  if (document.visibilityState === 'visible' && S.started) {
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
  let mp;
  try {
    mp = await import(`${MP_BASE}/vision_bundle.mjs`);
    S.vision = await mp.FilesetResolver.forVisionTasks(`${MP_BASE}/wasm`);
  } catch (e) {
    console.error(e);
    caption('Nie udało się wczytać modeli (sieć?) — działa kompas i głos', { ms: 8000, important: true });
    return;
  }
  const [hand, obj] = await Promise.allSettled([
    createTask(mp.HandLandmarker, MODEL_HAND, {
      numHands: 1, minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5,
    }),
    createTask(mp.ObjectDetector, MODEL_OBJECTS, {
      scoreThreshold: C.DETECT.SCORE, maxResults: C.DETECT.MAX_RESULTS,
    }),
  ]);
  S.mp = mp;
  if (hand.status === 'fulfilled') { S.hand = hand.value.task; S.handDelegate = hand.value.delegate; }
  if (obj.status === 'fulfilled') { S.objects = obj.value.task; S.objDelegate = obj.value.delegate; }
  if (S.hand && S.objects) caption('gotowe · powiedz „Monday, pomoc”', { ms: 4000 });
  else if (S.objects) caption('Bez śledzenia dłoni — dotykaj obiektów', { ms: 6000, important: true });
  else if (S.hand) caption('Bez rozpoznawania obiektów', { ms: 6000, important: true });
  else caption('Modele się nie wczytały', { ms: 6000, important: true });
}

/** Najpierw GPU, przy błędzie CPU. */
async function createTask(Cls, modelUrl, extra, delegates = ['GPU', 'CPU']) {
  let lastErr;
  for (const delegate of delegates) {
    try {
      const task = await Cls.createFromOptions(S.vision, {
        baseOptions: { modelAssetPath: modelUrl, delegate },
        runningMode: 'VIDEO',
        ...extra,
      });
      return { task, delegate };
    } catch (e) {
      lastErr = e;
      console.warn(`${Cls.name} ${delegate}:`, e);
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
    const r = await createTask(isHand ? S.mp.HandLandmarker : S.mp.ObjectDetector,
      isHand ? MODEL_HAND : MODEL_OBJECTS,
      isHand ? { numHands: 1 } : { scoreThreshold: C.DETECT.SCORE, maxResults: C.DETECT.MAX_RESULTS },
      ['CPU']);
    if (isHand) { S.hand = r.task; S.handDelegate = 'CPU'; } else { S.objects = r.task; S.objDelegate = 'CPU'; }
  } catch (e) {
    caption(isHand ? 'Śledzenie dłoni wyłączone' : 'Rozpoznawanie obiektów wyłączone', { ms: 5000 });
  }
}

// MediaPipe wymaga rosnących znaczników czasu, osobno dla każdego zadania.
const nextTs = (prev) => Math.max(prev + 1, Math.round(performance.now()));

function runObjects(now) {
  const v = el.video;
  const t0 = performance.now();
  try {
    S.objTs = nextTs(S.objTs);
    const res = S.objects.detectForVideo(v, S.objTs);
    S.dets = C.suppressDuplicates((res.detections || [])
      .filter((d) => d.boundingBox && d.categories?.length)
      .map((d) => ({
        label: d.categories[0].categoryName,
        score: d.categories[0].score,
        x: d.boundingBox.originX, y: d.boundingBox.originY,
        w: d.boundingBox.width, h: d.boundingBox.height,
      })));
    S.detYaw = S.yaw ?? 0;
    S.detPitch = S.pitch;
    S.detAt = now;
  } catch (e) {
    console.warn('detekcja obiektów:', e);
    if (S.objDelegate === 'GPU') fallbackToCpu('objects'); else S.objects = null;
  }
  S.objMs = performance.now() - t0;
  S.nextObjAt = now + C.nextDetectInterval(S.objMs);
}

function runHand() {
  const t0 = performance.now();
  try {
    S.handTs = nextTs(S.handTs);
    const res = S.hand.detectForVideo(el.video, S.handTs);
    S.landmarks = res.landmarks?.[0] || null;
  } catch (e) {
    console.warn('detekcja dłoni:', e);
    S.landmarks = null;
    if (S.handDelegate === 'GPU') fallbackToCpu('hand'); else S.hand = null;
  }
  const ms = performance.now() - t0;
  // Pierwsze wywołania są wolne (rozgrzewka modelu) — nie psujemy nimi średniej.
  S.handRuns = (S.handRuns || 0) + 1;
  if (S.handRuns > 3) S.handAvgMs = S.handAvgMs ? S.handAvgMs * 0.9 + ms * 0.1 : ms;
  // Gest liczymy tylko przy świeżym wyniku (nie w każdej klatce ekranu).
  const F = frame();
  const g = tracker.update(S.landmarks, F.w, F.h);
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
    } else if (S.hand && S.frameNo % C.handFrameStride(S.handAvgMs) === 0) {
      runHand();
    }
  }
  if (!S.hand && S.landmarks) { S.landmarks = null; tracker.reset(); S.gesture = { pose: 'none', cursor: null, pinchStart: false }; }

  const view = buildView(now);
  handleGestures(view, now);
  draw(view, now);

  if (S.frameNo % 15 === 0) {
    el.perf.textContent = (S.objects || S.hand)
      ? `obj ${Math.round(S.objMs)}ms ${S.objDelegate.toLowerCase()} · dłoń ${Math.round(S.handAvgMs)}ms ${S.handDelegate.toLowerCase()}`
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

  // Ramki obiektów (przesunięte o obrót od chwili detekcji) → ekran.
  let dets = [];
  if (now - S.detAt < C.DETECT.STALE_MS) {
    const dYaw = C.angleDiff(yaw, S.detYaw), dPitch = S.pitch - S.detPitch;
    dets = S.dets.map((d) => {
      const b = C.shiftBox(d, dYaw, dPitch, fp);
      const p = C.videoToScreen(T, b.x, b.y);
      return { ...d, vx: b.x, vy: b.y, sx: p.x, sy: p.y, sw: b.w * T.s, sh: b.h * T.s };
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
  S.hold = { kind: null, progress: 0 };
  if (!view.hand) {
    g.pinchStart = false;
    openHold.update(null, now);
    fistHold.update(null, now);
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

  // Otwarta dłoń przytrzymana → duża mapa.
  const o = openHold.update(g.pose === 'open' ? 'open' : null, now);
  if (o.progress > 0) S.hold = { kind: 'open', progress: o.progress };
  if (o.fired) toggleMap();

  // Pięść nad pinezką przytrzymana → usuń.
  const target = g.pose === 'fist' ? pinAtScreen(view, view.cursor.x, view.cursor.y, PIN_HIT_PX * 1.3) : null;
  const f = fistHold.update(target ? 'fist:' + target.id : null, now);
  if (f.progress > 0) S.hold = { kind: 'fist', progress: f.progress };
  if (f.fired && target) deletePin(target, view);
}

// ---------------------------------------------------------------------------
// Akcje na pinezkach
// ---------------------------------------------------------------------------

function savePinFromDet(view, det, name) {
  const cx = det.vx + det.w / 2, cy = det.vy + det.h / 2;
  const { bearing, elev } = C.pixelToAngles(cx, cy, view.yaw, S.pitch, view.F.w, view.F.h);
  const room = C.currentRoom(store);
  const dup = C.findNearbyPin(room.pins, bearing, elev, det.label);
  if (dup && !name) {
    selectPin(dup);
    caption(`już zapisane: ${dup.name}`, { ms: 2000 });
    return dup;
  }
  const dist = C.estimateDistance(det.label, det.w, det.h, view.F.w, view.F.h);
  const pin = C.addPin(store, { label: det.label, name, bearing, elev, dist });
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
  const view = lastView;
  const x = e.clientX, y = e.clientY;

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

function startVoice() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    setMic('off');
    caption('Ta przeglądarka nie rozpoznaje mowy', { ms: 5000, important: true });
    return;
  }
  if (S.voiceBlocked) return;
  pickVoice();
  try { speechSynthesis.onvoiceschanged = pickVoice; } catch (e) { /* brak */ }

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
      caption('Rozpoznawanie mowy potrzebuje sieci', { ms: 4000, important: true });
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

let restartTimer = 0;
function restartVoiceSoon() {
  if (!S.rec || S.voiceBlocked || document.hidden) return;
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

const HELP = 'Powiedz: Monday, zapisz kubek. Albo: nazwij, notatka, co to, gdzie jest, pokój, pokaż mapę, usuń, lista, reset.';
const ASK_ARG = {
  where: 'Czego szukasz?', room: 'Jaki pokój?', rename: 'Jak nazwać?', note: 'Jaka notatka?',
};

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
        say(`To ${C.labelPl(det.label)}, ${C.distancePhrase(d)}.`);
      } else {
        say('Nic tu nie rozpoznaję.');
      }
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
    c.strokeStyle = on ? COL.amber : COL.bone;
    c.globalAlpha = on ? 1 : 0.55;
    corners(c, d.sx, d.sy, d.sw, d.sh, Math.min(14, d.sw * 0.2, d.sh * 0.2));
    c.globalAlpha = 1;
    if (on) {
      const dist = C.estimateDistance(d.label, d.w, d.h, view.F.w, view.F.h);
      // nad ramką, a gdy tam jest kompas — w środku ramki
      const ly = d.sy - 9 < S.sat + 56 ? Math.max(S.sat + 56, d.sy) + 12 : d.sy - 9;
      label(c, `${C.labelPl(d.label)} ${C.fmtDist(dist)}`, Math.max(4, d.sx + 1), ly, COL.amber);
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
  const fistTarget = S.hold.kind === 'fist' ? fistHold.key?.slice(5) : null;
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
      c.strokeStyle = S.hold.kind === 'fist' ? COL.red : COL.amber;
      c.beginPath();
      c.arc(x, y, 16, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * S.hold.progress);
      c.stroke();
    }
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
