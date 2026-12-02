// core.js — "mózg" Monday bez przeglądarki.
// Same czyste funkcje: dostają liczby/tekst, zwracają liczby/tekst.
// Nie dotykają DOM-u, kamery ani czujników, więc da się je testować w Node
// (zobacz test/core.test.mjs).

// ============================================================================
// STROJENIE — tu zmieniaj progi. Wszystko inne korzysta z tych stałych.
// ============================================================================

export const GESTURE = {
  // Szczypnięcie = odległość czubek kciuka (4) – czubek wskazującego (8)
  // podzielona przez odległość nadgarstek (0) – środek dłoni (9, podstawa
  // palca środkowego). Dzięki dzieleniu próg nie zależy od tego, jak daleko
  // dłoń jest od kamery. Dwa progi = histereza (nie "migocze" na granicy).
  PINCH_ON: 0.28,           // włącz szczypnięcie poniżej
  PINCH_OFF: 0.42,          // wyłącz powyżej
  PINCH_INDEX_MIN: 0.85,    // wskazujący nie może być zwinięty (pięść ≠ szczypnięcie)

  // Palec wyprostowany / zgięty: porównujemy odległość nadgarstek→czubek
  // z odległością nadgarstek→staw środkowy (PIP).
  EXTENDED_RATIO: 1.15,     // czubek wyraźnie dalej niż staw → wyprostowany
  CURLED_RATIO: 0.95,       // czubek bliżej niż staw → zgięty

  OPEN_HOLD_MS: 1200,       // otwarta dłoń → przełącz dużą mapę
  FIST_HOLD_MS: 1000,       // pięść nad pinezką → usuń
  HOLD_GRACE_MS: 200,       // krótka utrata pozy nie zeruje licznika
  POSE_FRAMES: 2,           // tyle klatek z rzędu, zanim nowa poza się liczy
  CURSOR_SMOOTH: 0.5,       // 0..1; większe = kursor szybszy, ale drży
};

export const CAMERA = {
  FOV_LONG_DEG: 66,         // założone pole widzenia wzdłuż dłuższego boku obrazu
  WIDTH: 640,
  HEIGHT: 480,
};

export const DETECT = {
  MIN_MS: 300,              // najczęściej co 300 ms
  MAX_MS: 1500,             // najrzadziej co 1500 ms
  LOAD_FACTOR: 4,           // odstęp = 4 × czas ostatniej detekcji
  SCORE: 0.4,               // minimalna pewność obiektu
  MAX_RESULTS: 8,           // z zapasem, bo część odpadnie jako duplikaty
  STALE_MS: 2500,           // po tym czasie stare ramki znikają
  // Duplikaty: dwie ramki TEJ SAMEJ klasy to jeden obiekt, gdy pokrywają się mocno
  // (IoU) albo gdy mniejsza leży prawie cała w większej (np. tułów w całej sylwetce).
  DUP_IOU: 0.4,             // część wspólna / suma pól
  DUP_CONTAIN: 0.75,        // część wspólna / pole mniejszej ramki
};

export const DIST = { DEFAULT_SIZE_M: 0.5, MIN_M: 0.3, MAX_M: 8, UNKNOWN_M: 1.5 };
export const VOICE = { ARM_MS: 7000, LANG: 'pl-PL' };
export const ORIENT = { SMOOTH: 0.18, PITCH_SMOOTH: 0.25 };

// Słowa wybudzające po normalizacji (bez ogonków, małe litery).
// Rozpoznawanie mowy pl-PL zapisuje angielskie słowa różnie, stąd warianty.
export const WAKE_WORDS = [
  'monday', 'mondej', 'mondei', 'mandej', 'mandei', 'mondey', 'mondaj', 'mandaj',
  'mundej', 'monde', 'mandy', 'mondays', 'mondeja',
  // stare imię też działa:
  'jarvis', 'jarwis', 'jarvisa', 'jarwisa', 'dzarwis', 'dzarvis', 'dzarwisa',
  'dzarwiz', 'jarwiz', 'czarwis', 'jervis', 'dzervis',
];

// ============================================================================
// Drobne narzędzia
// ============================================================================

export const DEG = Math.PI / 180;
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

// ============================================================================
// Kąty
// ============================================================================

/** Sprowadza kąt do zakresu [0, 360). */
export function wrap360(a) {
  a %= 360;
  return a < 0 ? a + 360 : a;
}

/** Najkrótsza różnica a − b w stopniach, w zakresie (−180, 180]. */
export function angleDiff(a, b) {
  const d = wrap360(a - b);
  return d > 180 ? d - 360 : d;
}

/**
 * Wygładzanie kąta z zawijaniem: 359° → 1° to ruch o 2°, a nie o 358°.
 * k = 0..1 (jaką część drogi do nowej wartości robimy w jednym kroku).
 */
export function smoothAngle(prev, next, k) {
  if (prev == null || !Number.isFinite(prev)) return wrap360(next);
  return wrap360(prev + angleDiff(next, prev) * k);
}

/**
 * Wektor "do przodu" tylnej kamery w układzie świata (x = wschód,
 * y = północ, z = góra) z kątów deviceorientation.
 * Specyfikacja: R = Rz(alpha) · Rx(beta) · Ry(gamma). Tylna kamera patrzy
 * wzdłuż −Z urządzenia, więc forward = R · (0, 0, −1) = −(trzecia kolumna R).
 */
export function forwardFromOrientation(alpha, beta, gamma) {
  const a = alpha * DEG, b = beta * DEG, g = gamma * DEG;
  const ca = Math.cos(a), sa = Math.sin(a);
  const cb = Math.cos(b), sb = Math.sin(b);
  const cg = Math.cos(g), sg = Math.sin(g);
  return [
    -(ca * sg + sa * sb * cg),
    -(sa * sg - ca * sb * cg),
    -(cb * cg),
  ];
}

/**
 * yaw = kierunek kompasowy kamery (0 = północ, 90 = wschód),
 * pitch = nachylenie (+ do góry, − w dół). Działa niezależnie od tego,
 * jak przechylony jest telefon (to jest ta "kompensacja pochylenia").
 * Gdy kamera patrzy prawie pionowo, yaw jest nieokreślony → null.
 */
export function yawPitchFromOrientation(alpha, beta, gamma) {
  const [x, y, z] = forwardFromOrientation(alpha, beta, gamma);
  const h = Math.hypot(x, y);
  return {
    yaw: h < 0.08 ? null : wrap360(Math.atan2(x, y) / DEG),
    pitch: Math.atan2(z, h) / DEG,
  };
}

/** Kierunek (azymut, wysokość) → wektor jednostkowy w układzie świata. */
export function dirFromAngles(bearing, elev) {
  const b = bearing * DEG, e = elev * DEG;
  return [Math.cos(e) * Math.sin(b), Math.cos(e) * Math.cos(b), Math.sin(e)];
}

/** Osie kamery w świecie: f = przód, r = prawo, u = góra (bez obrotu wokół osi patrzenia). */
export function cameraBasis(yaw, pitch) {
  const f = dirFromAngles(yaw, pitch);
  const y = yaw * DEG;
  const r = [Math.cos(y), -Math.sin(y), 0];
  const u = cross(r, f);
  return { f, r, u };
}

// ============================================================================
// Kamera: ogniskowa, rzutowanie, object-fit: cover
// ============================================================================

/** Ogniskowa w pikselach dla obrazu w×h przy polu widzenia fov (dłuższy bok). */
export function focalPx(w, h, fovLongDeg = CAMERA.FOV_LONG_DEG) {
  return (Math.max(w, h) / 2) / Math.tan((fovLongDeg * DEG) / 2);
}

/**
 * Rzutuje kierunek (bearing, elev) na obraz kamery w×h patrzącej w (yaw, pitch).
 * Zwraca {x, y} w pikselach obrazu (gdy przed kamerą), inView oraz dirAngle:
 * kąt (radiany, oś y w dół), w którą stronę obrazu leży punkt — do strzałek.
 */
export function projectDirection(bearing, elev, yaw, pitch, w, h, fov = CAMERA.FOV_LONG_DEG) {
  const d = dirFromAngles(bearing, elev);
  const { f, r, u } = cameraBasis(yaw, pitch);
  const z = dot(d, f), x = dot(d, r), y = dot(d, u);
  const dirAngle = Math.atan2(-y, x);
  if (z <= 0.05) return { x: null, y: null, inView: false, behind: true, dirAngle };
  const fp = focalPx(w, h, fov);
  const px = w / 2 + (fp * x) / z;
  const py = h / 2 - (fp * y) / z;
  const inView = px >= 0 && px <= w && py >= 0 && py <= h;
  return { x: px, y: py, inView, behind: false, dirAngle };
}

/** Odwrotność rzutowania: piksel obrazu → kierunek w świecie. */
export function pixelToAngles(px, py, yaw, pitch, w, h, fov = CAMERA.FOV_LONG_DEG) {
  const fp = focalPx(w, h, fov);
  const x = (px - w / 2) / fp;
  const y = -(py - h / 2) / fp;
  const { f, r, u } = cameraBasis(yaw, pitch);
  const d = [0, 1, 2].map((i) => r[i] * x + u[i] * y + f[i]);
  const n = Math.hypot(d[0], d[1], d[2]);
  return {
    bearing: wrap360(Math.atan2(d[0], d[1]) / DEG),
    elev: Math.asin(clamp(d[2] / n, -1, 1)) / DEG,
  };
}

/**
 * object-fit: cover — wideo vw×vh jest skalowane tak, by wypełnić ekran sw×sh,
 * a nadmiar jest obcinany po równo z obu stron.
 */
export function coverTransform(vw, vh, sw, sh) {
  const s = Math.max(sw / vw, sh / vh);
  return { s, ox: (sw - vw * s) / 2, oy: (sh - vh * s) / 2 };
}
export const videoToScreen = (t, x, y) => ({ x: x * t.s + t.ox, y: y * t.s + t.oy });
export const screenToVideo = (t, x, y) => ({ x: (x - t.ox) / t.s, y: (y - t.oy) / t.s });

/**
 * Punkt na krawędzi prostokąta w×h (z marginesem m) w kierunku ang od środka.
 * Służy do rysowania strzałek do pinezek poza kadrem.
 */
export function edgePoint(ang, w, h, m = 20) {
  const hw = w / 2 - m, hh = h / 2 - m;
  const dx = Math.cos(ang), dy = Math.sin(ang);
  const tx = Math.abs(dx) > 1e-9 ? hw / Math.abs(dx) : Infinity;
  const ty = Math.abs(dy) > 1e-9 ? hh / Math.abs(dy) : Infinity;
  const t = Math.min(tx, ty);
  return { x: w / 2 + dx * t, y: h / 2 + dy * t };
}

/**
 * Ramki z detekcji są sprzed chwili (detekcja jest rzadka). Przesuwamy je
 * o to, o ile od tamtej pory obrócił się telefon, żeby "trzymały się" obiektów.
 */
export function shiftBox(box, dYaw, dPitch, fp) {
  return {
    ...box,
    x: box.x - Math.tan(dYaw * DEG) * fp,
    y: box.y + Math.tan(dPitch * DEG) * fp,
  };
}

/** Najmniejsza ramka zawierająca punkt (x, y), z tolerancją pad. */
export function detectionAt(dets, x, y, pad = 0) {
  let best = null, bestArea = Infinity;
  for (const d of dets) {
    if (x >= d.x - pad && x <= d.x + d.w + pad && y >= d.y - pad && y <= d.y + d.h + pad) {
      const area = d.w * d.h;
      if (area < bestArea) { best = d; bestArea = area; }
    }
  }
  return best;
}

/** Jak bardzo dwie ramki {x, y, w, h} na siebie zachodzą: iou i contain (względem mniejszej). */
export function boxOverlap(a, b) {
  const iw = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const ih = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = iw * ih;
  const areaA = a.w * a.h, areaB = b.w * b.h;
  if (!inter || !areaA || !areaB) return { iou: 0, contain: 0 };
  return { iou: inter / (areaA + areaB - inter), contain: inter / Math.min(areaA, areaB) };
}

/**
 * Usuwa powtórzone ramki tego samego obiektu. Idziemy od najpewniejszej;
 * ramkę odrzucamy, gdy mocno zachodzi na już zachowaną ramkę tej samej klasy.
 * Różne klasy (np. kot na kanapie) zostają.
 */
export function suppressDuplicates(dets, iouMax = DETECT.DUP_IOU, containMax = DETECT.DUP_CONTAIN) {
  const keep = [];
  for (const d of [...dets].sort((a, b) => b.score - a.score)) {
    const dup = keep.some((k) => {
      if (k.label !== d.label) return false;
      const o = boxOverlap(k, d);
      return o.iou > iouMax || o.contain > containMax;
    });
    if (!dup) keep.push(d);
  }
  return keep;
}

/** Ramka, której środek jest najbliżej punktu (maks. maxDist). */
export function nearestDetection(dets, x, y, maxDist) {
  let best = null, bestD = maxDist;
  for (const d of dets) {
    const dd = Math.hypot(d.x + d.w / 2 - x, d.y + d.h / 2 - y);
    if (dd <= bestD) { best = d; bestD = dd; }
  }
  return best;
}

// ============================================================================
// Odległość z rozmiaru ramki
// ============================================================================

// Typowy największy wymiar obiektu w metrach (nazwy klas COCO).
export const CLASS_SIZE_M = {
  person: 1.7, chair: 0.9, couch: 2.0, bed: 2.0, 'dining table': 1.4, tv: 1.0,
  laptop: 0.35, keyboard: 0.45, mouse: 0.11, remote: 0.18, 'cell phone': 0.15,
  cup: 0.1, bottle: 0.25, 'wine glass': 0.2, bowl: 0.16, book: 0.24, clock: 0.3,
  vase: 0.25, 'potted plant': 0.5, refrigerator: 1.8, microwave: 0.5, oven: 0.6,
  sink: 0.6, toilet: 0.7, toaster: 0.3, backpack: 0.45, handbag: 0.35,
  suitcase: 0.65, umbrella: 0.9, tie: 0.5, cat: 0.45, dog: 0.6, 'teddy bear': 0.3,
  scissors: 0.18, toothbrush: 0.19, 'hair drier': 0.25, banana: 0.2, apple: 0.08,
  orange: 0.08, 'sports ball': 0.22, bicycle: 1.7, car: 4.5, bench: 1.5,
  spoon: 0.18, fork: 0.19, knife: 0.22, pizza: 0.3, cake: 0.25, sandwich: 0.15,
  donut: 0.1, bird: 0.2, skateboard: 0.8, 'tennis racket': 0.68,
};

/** dist = typowy_rozmiar × ogniskowa / max(szer, wys ramki), obcięte do 0,3–8 m. */
export function estimateDistance(label, boxW, boxH, frameW, frameH, fov = CAMERA.FOV_LONG_DEG) {
  const px = Math.max(boxW, boxH);
  if (!(px > 0)) return null;
  const size = CLASS_SIZE_M[label] ?? DIST.DEFAULT_SIZE_M;
  return clamp((size * focalPx(frameW, frameH, fov)) / px, DIST.MIN_M, DIST.MAX_M);
}

// ============================================================================
// Mapa z góry
// ============================================================================

/**
 * Pozycja pinezki na mapie (metry). Kierunek patrzenia = do góry ekranu,
 * więc x > 0 to prawo, y < 0 to przód.
 */
export function mapPoint(pin, yaw) {
  const rel = angleDiff(pin.bearing, yaw ?? 0);
  const d = (pin.dist ?? DIST.UNKNOWN_M) * Math.cos((pin.elev || 0) * DEG);
  return { x: Math.sin(rel * DEG) * d, y: -Math.cos(rel * DEG) * d, d, rel };
}

// ============================================================================
// Tempo detekcji
// ============================================================================

/** Odstęp do następnej detekcji obiektów: wolna detekcja → rzadziej. */
export function nextDetectInterval(durMs, cfg = DETECT) {
  return clamp(durMs * cfg.LOAD_FACTOR, cfg.MIN_MS, cfg.MAX_MS);
}

/** Co którą klatkę liczyć dłoń, gdy średni czas jej detekcji rośnie. */
export function handFrameStride(avgMs) {
  if (!(avgMs > 0) || avgMs <= 35) return 1;
  if (avgMs <= 70) return 2;
  return 3;
}

// ============================================================================
// Gesty
// ============================================================================

const FINGERS = [[8, 6], [12, 10], [16, 14], [20, 18]]; // [czubek, staw PIP]

/**
 * Liczby opisujące dłoń. lm = 21 punktów MediaPipe (x, y znormalizowane 0..1),
 * w, h = wymiary obrazu, żeby odległości liczyć w pikselach (obraz nie jest kwadratem).
 */
export function handMetrics(lm, w = 1, h = 1) {
  const P = (i) => [lm[i].x * w, lm[i].y * h];
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const wrist = P(0);
  const ref = dist(wrist, P(9)) || 1e-6;
  const ratios = FINGERS.map(([tip, pip]) => dist(wrist, P(tip)) / (dist(wrist, P(pip)) || 1e-6));
  return {
    ref,
    pinch: dist(P(4), P(8)) / ref,
    indexRatio: ratios[0],
    ratios,
    cursor: { x: (lm[4].x + lm[8].x) / 2, y: (lm[4].y + lm[8].y) / 2 },
  };
}

/** Poza dłoni: 'pinch' | 'open' | 'fist' | 'other'. */
export function classifyPose(m, pinching, cfg = GESTURE) {
  if (pinching) return 'pinch';
  const extended = m.ratios.filter((r) => r > cfg.EXTENDED_RATIO).length;
  const curled = m.ratios.filter((r) => r < cfg.CURLED_RATIO).length;
  if (extended === 4 && m.pinch > cfg.PINCH_OFF) return 'open';
  if (curled === 4) return 'fist';
  return 'other';
}

/**
 * Śledzi dłoń klatka po klatce: histereza szczypnięcia, stabilna poza,
 * wygładzony kursor. update(null) = dłoń zniknęła.
 */
export class GestureTracker {
  constructor(cfg = GESTURE) {
    this.cfg = cfg;
    this.reset();
  }
  reset() {
    this.pinching = false;
    this.pose = 'none';
    this.cursor = null;
    this._cand = null;
    this._candN = 0;
  }
  update(lm, w = 1, h = 1) {
    if (!lm) {
      const was = this.pinching;
      this.reset();
      return { pose: 'none', cursor: null, pinchStart: false, pinchEnd: was, metrics: null };
    }
    const c = this.cfg;
    const m = handMetrics(lm, w, h);
    let pinchStart = false, pinchEnd = false;
    if (!this.pinching && m.pinch < c.PINCH_ON && m.indexRatio >= c.PINCH_INDEX_MIN) {
      this.pinching = true; pinchStart = true;
    } else if (this.pinching && m.pinch > c.PINCH_OFF) {
      this.pinching = false; pinchEnd = true;
    }
    const raw = classifyPose(m, this.pinching, c);
    if (raw === this._cand) this._candN++;
    else { this._cand = raw; this._candN = 1; }
    if (raw === 'pinch' || this._candN >= c.POSE_FRAMES) this.pose = raw;

    const k = c.CURSOR_SMOOTH;
    this.cursor = this.cursor
      ? { x: this.cursor.x + (m.cursor.x - this.cursor.x) * k, y: this.cursor.y + (m.cursor.y - this.cursor.y) * k }
      : { ...m.cursor };
    return { pose: this.pose, cursor: this.cursor, pinchStart, pinchEnd, metrics: m };
  }
}

/**
 * Licznik przytrzymania. update(klucz, czas): klucz to "co trzymamy"
 * (np. 'open' albo 'fist:<id pinezki>'), null = nic. Zmiana klucza zeruje
 * licznik. Po odpaleniu czeka, aż puścisz (żeby nie odpalał w kółko).
 */
export class HoldTimer {
  constructor(ms, grace = GESTURE.HOLD_GRACE_MS) {
    this.ms = ms;
    this.grace = grace;
    this.key = null;
    this.start = 0;
    this.lastSeen = 0;
    this.fired = false;
  }
  update(key, t) {
    if (key != null) {
      if (key !== this.key) { this.key = key; this.start = t; this.fired = false; }
      this.lastSeen = t;
    } else if (this.key != null && t - this.lastSeen > this.grace) {
      this.key = null; this.fired = false;
    }
    if (this.key == null || this.fired) return { key: this.key, progress: 0, fired: false };
    const now = key != null ? t : this.lastSeen; // w okresie łaski licznik stoi
    const p = Math.min(1, (now - this.start) / this.ms);
    if (p >= 1 && key != null) { this.fired = true; return { key: this.key, progress: 1, fired: true }; }
    return { key: this.key, progress: p, fired: false };
  }
}

// ============================================================================
// Tekst i komendy głosowe
// ============================================================================

/** Małe litery, bez polskich znaków i interpunkcji: "Gdzie JEST łyżka?" → "gdzie jest lyzka". */
export function normalize(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Dzieli wypowiedź na słowa i dla każdego trzyma wersję oryginalną i
 * znormalizowaną. Komendy rozpoznajemy po wersji znormalizowanej,
 * a nazwy wycinamy z oryginału (zostają ogonki i wielkość liter).
 */
export function tokenize(text) {
  return String(text ?? '')
    .split(/[\s\-–—]+/)
    .map((orig) => ({ orig, norm: normalize(orig).replace(/ /g, '') }))
    .filter((t) => t.norm);
}

/** Szuka słowa wybudzającego (także rozbitego na dwa słowa, np. "man dej"). */
export function findWake(tokens, words = WAKE_WORDS) {
  const set = new Set(words);
  for (let i = 0; i < tokens.length; i++) {
    if (set.has(tokens[i].norm)) return { index: i, len: 1 };
    if (i + 1 < tokens.length && set.has(tokens[i].norm + tokens[i + 1].norm)) return { index: i, len: 2 };
  }
  return null;
}

const FILLERS = new Set(['prosze', 'hej', 'hey', 'ok', 'okej', 'okay', 'no', 'a', 'czy', 'mozesz', 'moglbys', 'moglabys', 'teraz']);

// Kolejność ma znaczenie: bardziej szczegółowe wzorce wyżej.
// Każdy wzorzec dopasowuje POCZĄTEK komendy; reszta słów to argument.
const COMMANDS = [
  { type: 'mapHide', re: /^(ukryj|schowaj|zamknij|zwin|zmniejsz) (mape|mapke)/ },
  { type: 'mapShow', re: /^((pokaz|otworz|powieksz|rozwin) (mape|mapke)|mapa|mapka)/ },
  { type: 'note', re: /^((dodaj |zapisz |nowa )?notatk[aeiy]|notuj|zanotuj|notka)( do (tego|niej|niego))?( ze)?/, arg: true, needArg: true },
  { type: 'list', re: /^(lista|wymien( wszystko)?|pokaz liste|co (zapisales|zapisalas|zapamietales|zapamietalas|pamietasz|tu mam)|jakie (sa )?(pinezki|rzeczy))/ },
  { type: 'help', re: /^(pomoc|pomocy|co umiesz|jak to dziala|komendy)/ },
  // Usunięcie WSZYSTKIEGO — musi stać przed zwykłym 'delete', inaczej "usuń dane" = usuń pinezkę "dane".
  // Warianty "dane" to też typowe pomyłki rozpoznawania ("danie", "Dany"); i tak pytamy o potwierdzenie.
  { type: 'wipe', re: /^((usun|usunac|skasuj|skasowac|kasuj|wykasuj|wyczysc|wymaz) (te |to |wszystkie |cale |moje |swoje )?(dane|danych|danie|dany|wszystko|pamiec|pamieci|pinezki)|zapomnij wszystko|reset)/ },
  // Odpowiedzi na pytanie "na pewno?"
  { type: 'confirm', re: /^(tak|potwierdzam|zgoda|na pewno)/ },
  { type: 'cancel', re: /^(nie|anuluj|stop|zostaw|zostaw to)/ },
  { type: 'what', re: /^(co to( jest)?|co (widzisz|jest przede mna|tu jest|tam jest)|co to za)/ },
  { type: 'where', re: /^(gdzie (jest|sa|lezy|leza|stoi|stoja|zostawilem|zostawilam|polozylem|polozylam)|gdzie|znajdz|szukaj|wyszukaj|pokaz gdzie)( (moj|moja|moje|moi|mojego|moich))?/, arg: true, needArg: true },
  { type: 'room', re: /^((zmien |przelacz )?(pokoj|pokoju)( na)?|nowy pokoj|(przejdz|idz|wejdz) do( pokoju)?|jestem w( pokoju)?)/, arg: true, needArg: true },
  { type: 'rename', re: /^(nazwij|zmien nazwe|przemianuj)( to| ten| te| tego| ja| go| pinezke)?( na| jako)?/, arg: true, needArg: true },
  { type: 'save', re: /^(zapisz|zapamietaj|przypnij|oznacz|dodaj)( to| ten| te| tego| ta)?( jako)?/, arg: true },
  { type: 'delete', re: /^(usun|usunac|skasuj|kasuj|wyrzuc)( to| ten| te| tego| ta| pinezke)?/, arg: true },
].map((c) => ({ ...c, re: new RegExp(c.re.source + '(?= |$)') }));

const trimPunct = (s) => s.replace(/^[\s.,!?;:"'„”«»()]+|[\s.,!?;:"'„”«»()]+$/g, '');

/**
 * Tokeny (już bez słowa wybudzającego) → komenda.
 * Zwraca { type, arg?, missingArg? } albo { type: 'unknown', text }.
 */
export function parseCommandTokens(tokens) {
  let toks = tokens.slice();
  while (toks.length && FILLERS.has(toks[0].norm)) toks.shift();
  while (toks.length && toks[toks.length - 1].norm === 'prosze') toks.pop();
  if (!toks.length) return null;
  const norm = toks.map((t) => t.norm).join(' ');
  for (const c of COMMANDS) {
    const m = c.re.exec(norm);
    if (!m) continue;
    const used = m[0].split(' ').length;
    const cmd = { type: c.type };
    if (c.arg) {
      const arg = trimPunct(toks.slice(used).map((t) => t.orig).join(' '));
      if (arg) cmd.arg = arg;
      else if (c.needArg) cmd.missingArg = true;
    }
    return cmd;
  }
  return { type: 'unknown', text: toks.map((t) => t.orig).join(' ') };
}

/**
 * Cała wypowiedź → { wake, command }.
 * - "Monday" samo → wake: true, command: null (uzbraja nasłuch),
 * - "Monday, zapisz kubek" → wake + komenda w jednym,
 * - bez słowa wybudzającego komenda liczy się tylko, gdy armed = true.
 */
export function parseUtterance(text, armed = false) {
  const toks = tokenize(text);
  const w = findWake(toks);
  let rest;
  if (w) rest = toks.slice(w.index + w.len);
  else if (armed) rest = toks;
  else return { wake: false, command: null };
  return { wake: !!w, command: parseCommandTokens(rest) };
}

/**
 * Rozpoznawanie mowy podaje kilka wersji tego, co usłyszało.
 * Wybieramy najlepszą: najpierw taką ze słowem wybudzającym i znaną komendą.
 */
export function pickAlternative(texts, armed = false) {
  const parsed = texts.map((t) => parseUtterance(t, armed));
  const known = (p) => p.command && p.command.type !== 'unknown';
  const best =
    parsed.find((p) => p.wake && known(p)) ||
    (armed && parsed.find((p) => known(p))) ||
    parsed.find((p) => p.wake) ||
    parsed[0] || { wake: false, command: null };
  // "usuń dane" bywa słyszane jako "usuń danie" albo "usuń te dane" i wtedy wygrywałoby zwykłe
  // usuwanie. Jeśli KTÓRAKOLWIEK wersja to "usuń dane", wybieramy ją — i tak pyta o potwierdzenie.
  if (best.command?.type === 'delete') {
    const wipe = parsed.find((p) => (p.wake || armed) && p.command?.type === 'wipe');
    if (wipe) return wipe;
  }
  return best;
}

// ============================================================================
// Odpowiedzi po polsku
// ============================================================================

/** Kierunek względem patrzenia: 0 = przed tobą, 90 = po prawej. */
export function directionPhrase(relDeg) {
  const a = angleDiff(relDeg, 0);
  const s = Math.abs(a);
  if (s <= 25) return 'przed tobą';
  const side = a > 0 ? 'po prawej' : 'po lewej';
  if (s <= 65) return `z przodu ${side}`;
  if (s <= 115) return side;
  if (s <= 155) return `z tyłu ${side}`;
  return 'za tobą';
}

/** 2 → "około 2 metrów", 1 → "około metra", 1.5 → "około półtora metra". */
export function distancePhrase(m) {
  if (m == null || !Number.isFinite(m)) return '';
  if (m < 0.75) return 'mniej niż metr';
  const r = Math.round(m * 2) / 2;
  if (r === 1) return 'około metra';
  if (r === 1.5) return 'około półtora metra';
  if (!Number.isInteger(r)) return `około ${String(r).replace('.', ',')} metra`;
  return `około ${r} metrów`;
}

/** "1,2 m" — krótko, do etykiet. */
export function fmtDist(m) {
  if (m == null || !Number.isFinite(m)) return '';
  return `${(Math.round(m * 10) / 10).toFixed(1).replace('.', ',')} m`;
}

/** Odpowiedź na "gdzie jest": "klucze: po prawej, około 2 metrów". */
export function whereAnswer(pin, yaw) {
  const rel = angleDiff(pin.bearing, yaw ?? 0);
  let s = `${pin.name}: ${directionPhrase(rel)}, ${distancePhrase(pin.dist)}`;
  if (pin.elev > 25) s += ', wysoko';
  else if (pin.elev < -30) s += ', nisko';
  return s + '.';
}

/** "a, b i c" */
export function joinPl(items) {
  if (items.length <= 1) return items.join('');
  return items.slice(0, -1).join(', ') + ' i ' + items[items.length - 1];
}

// ============================================================================
// Nazwy klas COCO po polsku
// ============================================================================

export const LABEL_PL = {
  person: 'osoba', bicycle: 'rower', car: 'samochód', motorcycle: 'motocykl',
  bus: 'autobus', truck: 'ciężarówka', bench: 'ławka', bird: 'ptak', cat: 'kot',
  dog: 'pies', horse: 'koń', backpack: 'plecak', umbrella: 'parasol',
  handbag: 'torebka', tie: 'krawat', suitcase: 'walizka', 'sports ball': 'piłka',
  bottle: 'butelka', 'wine glass': 'kieliszek', cup: 'kubek', fork: 'widelec',
  knife: 'nóż', spoon: 'łyżka', bowl: 'miska', banana: 'banan', apple: 'jabłko',
  sandwich: 'kanapka', orange: 'pomarańcza', broccoli: 'brokuł', carrot: 'marchewka',
  pizza: 'pizza', donut: 'pączek', cake: 'ciasto', chair: 'krzesło', couch: 'kanapa',
  'potted plant': 'roślina', bed: 'łóżko', 'dining table': 'stół', toilet: 'toaleta',
  tv: 'telewizor', laptop: 'laptop', mouse: 'mysz', remote: 'pilot',
  keyboard: 'klawiatura', 'cell phone': 'telefon', microwave: 'mikrofalówka',
  oven: 'piekarnik', toaster: 'toster', sink: 'zlew', refrigerator: 'lodówka',
  book: 'książka', clock: 'zegar', vase: 'wazon', scissors: 'nożyczki',
  'teddy bear': 'miś', 'hair drier': 'suszarka', toothbrush: 'szczoteczka',
};
export const labelPl = (label) => LABEL_PL[label] ?? label;

// ============================================================================
// Pokoje i pinezki (zwykłe obiekty, łatwe do zapisania w localStorage)
// ============================================================================

let uidCounter = 0;
export const uid = (p) => `${p}${Date.now().toString(36)}${(uidCounter++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

export function makeRoom(name) {
  return { id: uid('r'), name, pins: [] };
}

export function createState() {
  const r = makeRoom('pokój 1');
  return { v: 1, rooms: [r], currentRoomId: r.id };
}

export const currentRoom = (s) => s.rooms.find((r) => r.id === s.currentRoomId) || s.rooms[0];

/** Przełącza na pokój o podanej nazwie; tworzy go, jeśli nie istnieje. */
export function switchRoom(s, name) {
  const q = normalize(name);
  let room = s.rooms.find((r) => normalize(r.name) === q) || s.rooms.find((r) => stemMatch(normalize(r.name), q));
  let created = false;
  if (!room) { room = makeRoom(name); s.rooms.push(room); created = true; }
  s.currentRoomId = room.id;
  return { room, created };
}

export function addPin(s, data, now = Date.now()) {
  const pin = { note: '', t: now, ...data, id: uid('p') };
  pin.name = data.name || labelPl(data.label) || 'punkt';
  currentRoom(s).pins.push(pin);
  return pin;
}

export function getPin(s, id) {
  for (const room of s.rooms) {
    const pin = room.pins.find((p) => p.id === id);
    if (pin) return { pin, room };
  }
  return null;
}

export function removePin(s, id) {
  for (const room of s.rooms) {
    const i = room.pins.findIndex((p) => p.id === id);
    if (i >= 0) return room.pins.splice(i, 1)[0];
  }
  return null;
}

/** Czy obok (w kierunku) jest już pinezka tego samego typu? Chroni przed duplikatami. */
export function findNearbyPin(pins, bearing, elev, label, maxDeg = 8) {
  return pins.find((p) =>
    p.label === label &&
    Math.abs(angleDiff(p.bearing, bearing)) <= maxDeg &&
    Math.abs((p.elev || 0) - elev) <= maxDeg) || null;
}

/** Dopasowanie odmienionych słów: "kluczy" ~ "klucze", "kubka" ~ "kubek". */
export function stemMatch(a, b) {
  const wa = a.split(' ').filter((w) => w.length >= 3);
  const wb = b.split(' ').filter((w) => w.length >= 3);
  for (const x of wa) for (const y of wb) {
    let k = 0;
    while (k < x.length && k < y.length && x[k] === y[k]) k++;
    if (k >= Math.max(3, Math.min(x.length, y.length) - 2)) return true;
  }
  return false;
}

/** 0 = brak, 1 = podobne, 2 = zawiera, 3 = identyczne. */
export function matchScore(query, pin) {
  const q = normalize(query);
  if (!q) return 0;
  let best = 0;
  for (const c of [pin.name, labelPl(pin.label), pin.label].filter(Boolean).map(normalize)) {
    if (c === q) best = Math.max(best, 3);
    else if (c.includes(q) || q.includes(c)) best = Math.max(best, 2);
    else if (stemMatch(c, q)) best = Math.max(best, 1);
  }
  return best;
}

/** Szuka pinezek we wszystkich pokojach; najlepsze trafienia i bieżący pokój pierwsze. */
export function findPins(s, query) {
  const out = [];
  for (const room of s.rooms) for (const pin of room.pins) {
    const score = matchScore(query, pin);
    if (score > 0) out.push({ pin, room, score, here: room.id === s.currentRoomId });
  }
  return out.sort((a, b) => b.score - a.score || b.here - a.here || b.pin.t - a.pin.t);
}

/** Sprawdza dane wczytane z localStorage; zwraca poprawny stan albo null. */
export function sanitizeState(obj) {
  if (!obj || typeof obj !== 'object' || !Array.isArray(obj.rooms)) return null;
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  const rooms = obj.rooms
    .filter((r) => r && typeof r.id === 'string' && typeof r.name === 'string' && Array.isArray(r.pins))
    .map((r) => ({
      id: r.id,
      name: r.name,
      pins: r.pins
        .filter((p) => p && typeof p.id === 'string' && num(p.bearing) && num(p.elev))
        .map((p) => ({
          id: p.id, label: typeof p.label === 'string' ? p.label : null,
          name: typeof p.name === 'string' && p.name ? p.name : 'punkt',
          note: typeof p.note === 'string' ? p.note : '',
          bearing: wrap360(p.bearing), elev: clamp(p.elev, -90, 90),
          dist: num(p.dist) ? clamp(p.dist, DIST.MIN_M, DIST.MAX_M) : DIST.UNKNOWN_M,
          t: num(p.t) ? p.t : 0,
        })),
    }));
  if (!rooms.length) return null;
  const currentRoomId = rooms.some((r) => r.id === obj.currentRoomId) ? obj.currentRoomId : rooms[0].id;
  return { v: 1, rooms, currentRoomId };
}
