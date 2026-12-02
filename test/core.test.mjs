// Testy czystych funkcji z core.js. Uruchom: npm test  (albo: node --test test/)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../core.js';
import { readFileSync } from 'node:fs';

const near = (a, b, eps = 1e-6, msg) =>
  assert.ok(Math.abs(a - b) <= eps, msg ?? `${a} ≉ ${b} (±${eps})`);

// ---------------------------------------------------------------------------
test('kąty: zawijanie, różnica, wygładzanie', () => {
  assert.equal(C.wrap360(-10), 350);
  assert.equal(C.wrap360(725), 5);
  assert.equal(C.angleDiff(10, 350), 20);
  assert.equal(C.angleDiff(350, 10), -20);
  assert.equal(C.angleDiff(180, 0), 180);
  // 350 → 10: idziemy przez 0, a nie przez 180
  near(C.smoothAngle(350, 10, 0.5), 0);
  near(C.smoothAngle(null, 370, 0.5), 10);
});

test('orientacja: telefon pionowo, kamera na północ', () => {
  const { yaw, pitch } = C.yawPitchFromOrientation(0, 90, 0);
  near(yaw, 0, 1e-6);
  near(pitch, 0, 1e-6);
});

test('orientacja: alpha rośnie przeciwnie do wskazówek zegara → yaw = 360 − alpha', () => {
  near(C.yawPitchFromOrientation(270, 90, 0).yaw, 90, 1e-6); // wschód
  near(C.yawPitchFromOrientation(90, 90, 0).yaw, 270, 1e-6); // zachód
});

test('orientacja: pochylenie zmienia pitch, a nie kierunek (kompensacja)', () => {
  for (const beta of [60, 75, 90, 105, 120]) {
    const r = C.yawPitchFromOrientation(300, beta, 0);
    near(r.yaw, 60, 1e-6, `beta=${beta}: yaw ${r.yaw}`);
    near(r.pitch, beta - 90, 1e-6, `beta=${beta}: pitch ${r.pitch}`);
  }
});

test('orientacja: telefon leży ekranem do góry → kamera w dół, yaw nieokreślony', () => {
  const r = C.yawPitchFromOrientation(0, 0, 0);
  near(r.pitch, -90, 1e-6);
  assert.equal(r.yaw, null);
});

test('orientacja: wektor do przodu ma długość 1', () => {
  for (const [a, b, g] of [[10, 80, 5], [200, 110, -30], [359, 45, 60]]) {
    const f = C.forwardFromOrientation(a, b, g);
    near(Math.hypot(...f), 1, 1e-9);
  }
});

// ---------------------------------------------------------------------------
test('rzutowanie: kierunek patrzenia trafia w środek obrazu', () => {
  const p = C.projectDirection(123, 10, 123, 10, 480, 640);
  near(p.x, 240, 1e-6); near(p.y, 320, 1e-6);
  assert.ok(p.inView);
});

test('rzutowanie: 10° w prawo → x = cx + f·tan(10°)', () => {
  const f = C.focalPx(480, 640);
  const p = C.projectDirection(10, 0, 0, 0, 480, 640);
  near(p.x, 240 + f * Math.tan(10 * C.DEG), 1e-6);
  near(p.y, 320, 1e-6);
});

test('rzutowanie: wyżej = mniejsze y na ekranie', () => {
  const p = C.projectDirection(0, 10, 0, 0, 480, 640);
  assert.ok(p.y < 320);
});

test('rzutowanie: za plecami → behind, strzałka wskazuje krótszy obrót', () => {
  const p = C.projectDirection(100, 0, 0, 0, 480, 640);
  assert.equal(p.behind, true);
  assert.equal(p.inView, false);
  assert.ok(Math.cos(p.dirAngle) > 0, 'obiekt po prawej → strzałka w prawo');
  const q = C.projectDirection(260, 0, 0, 0, 480, 640);
  assert.ok(Math.cos(q.dirAngle) < 0, 'obiekt po lewej → strzałka w lewo');
});

test('rzutowanie i odwrotność są zgodne (piksel → kąty → piksel)', () => {
  for (const [yaw, pitch] of [[0, 0], [350, 20], [123, -35]]) {
    for (const [px, py] of [[10, 20], [240, 320], [470, 600], [100, 500]]) {
      const a = C.pixelToAngles(px, py, yaw, pitch, 480, 640);
      const p = C.projectDirection(a.bearing, a.elev, yaw, pitch, 480, 640);
      near(p.x, px, 1e-6); near(p.y, py, 1e-6);
    }
  }
});

test('ogniskowa: 66° na dłuższym boku 640 px', () => {
  near(C.focalPx(480, 640), 320 / Math.tan(33 * C.DEG), 1e-9);
  near(C.focalPx(640, 480), C.focalPx(480, 640), 1e-9); // obrót obrazu nie zmienia f
});

test('object-fit: cover — wideo 480×640 na ekranie 360×800', () => {
  const t = C.coverTransform(480, 640, 360, 800);
  near(t.s, 1.25); near(t.ox, -120); near(t.oy, 0);
  const s = C.videoToScreen(t, 240, 320);
  near(s.x, 180); near(s.y, 400);
  const v = C.screenToVideo(t, s.x, s.y);
  near(v.x, 240); near(v.y, 320);
});

test('object-fit: cover — wideo 640×480 (poziomo) na ekranie pionowym', () => {
  const t = C.coverTransform(640, 480, 400, 800);
  near(t.s, 800 / 480);
  near(t.oy, 0);
  assert.ok(t.ox < 0, 'boki obcięte');
});

test('strzałka przy krawędzi', () => {
  const r = C.edgePoint(0, 400, 800, 20);
  near(r.x, 380); near(r.y, 400);
  const d = C.edgePoint(Math.PI / 2, 400, 800, 20);
  near(d.x, 200); near(d.y, 780);
});

test('przesunięcie ramki po obrocie telefonu', () => {
  const f = 500;
  const b = C.shiftBox({ x: 100, y: 100, w: 50, h: 50 }, 10, 0, f);
  assert.ok(b.x < 100, 'obrót w prawo → obiekt ucieka w lewo');
  const c = C.shiftBox({ x: 100, y: 100, w: 50, h: 50 }, 0, 10, f);
  assert.ok(c.y > 100, 'telefon w górę → obiekt ucieka w dół');
});

test('trafienie w ramkę: wygrywa najmniejsza', () => {
  const dets = [{ label: 'dining table', x: 0, y: 0, w: 300, h: 300 }, { label: 'cup', x: 100, y: 100, w: 30, h: 30 }];
  assert.equal(C.detectionAt(dets, 110, 110).label, 'cup');
  assert.equal(C.detectionAt(dets, 10, 10).label, 'dining table');
  assert.equal(C.detectionAt(dets, 400, 400), null);
  assert.equal(C.nearestDetection(dets, 115, 140, 50).label, 'cup');
});

test('duplikaty ramek: jedna osoba = jedna ramka', () => {
  const box = (label, score, x, y, w, h) => ({ label, score, x, y, w, h });
  const whole = box('person', 0.9, 100, 50, 200, 500);
  const torso = box('person', 0.6, 110, 60, 180, 220);   // cała w sylwetce
  const head = box('person', 0.45, 160, 50, 70, 80);     // też w środku
  const shifted = box('person', 0.5, 120, 70, 200, 500); // ta sama osoba, przesunięta (IoU wysokie)
  assert.deepEqual(C.suppressDuplicates([torso, head, whole, shifted]), [whole]);

  // dwie osoby obok siebie zostają
  const other = box('person', 0.7, 320, 60, 200, 480);
  assert.equal(C.suppressDuplicates([whole, other]).length, 2);

  // różne klasy zostają, nawet gdy jedna leży w drugiej (kot na kanapie)
  const couch = box('couch', 0.8, 0, 200, 600, 300), cat = box('cat', 0.7, 100, 250, 150, 100);
  assert.equal(C.suppressDuplicates([couch, cat]).length, 2);

  // prawdziwy wynik modelu ze zdjęcia burgera: fragmenty zachodzą słabo → zostają
  const burger = [box('sandwich', 0.69, 3, 29, 398, 291), box('sandwich', 0.49, 358, 70, 117, 201), box('sandwich', 0.43, 298, 3, 179, 150)];
  assert.equal(C.suppressDuplicates(burger).length, 3);

  const o = C.boxOverlap(whole, torso);
  near(o.contain, 1);
  assert.deepEqual(C.boxOverlap(whole, box('x', 1, 1000, 0, 10, 10)), { iou: 0, contain: 0 });
});

// ---------------------------------------------------------------------------
test('odległość z rozmiaru ramki', () => {
  const f = C.focalPx(480, 640);
  near(C.estimateDistance('cup', 50, 40, 480, 640), (0.1 * f) / 50, 1e-9);
  near(C.estimateDistance('nieznane', 100, 100, 480, 640), (0.5 * f) / 100, 1e-9);
  assert.equal(C.estimateDistance('person', 2, 2, 480, 640), 8);   // obcięcie z góry
  assert.equal(C.estimateDistance('cup', 600, 600, 480, 640), 0.3); // obcięcie z dołu
  assert.equal(C.estimateDistance('cup', 0, 0, 480, 640), null);
});

test('mapa: pinezka przed tobą jest u góry, po prawej — po prawej', () => {
  const front = C.mapPoint({ bearing: 90, elev: 0, dist: 2 }, 90);
  near(front.x, 0, 1e-9); near(front.y, -2, 1e-9);
  const right = C.mapPoint({ bearing: 180, elev: 0, dist: 1 }, 90);
  near(right.x, 1, 1e-9); near(right.y, 0, 1e-9);
  const up = C.mapPoint({ bearing: 0, elev: 60, dist: 2 }, 0);
  near(up.d, 1, 1e-9); // rzut na podłogę
});

test('tempo detekcji', () => {
  assert.equal(C.nextDetectInterval(20), 300);
  assert.equal(C.nextDetectInterval(150), 600);
  assert.equal(C.nextDetectInterval(900), 1500);
  assert.equal(C.handFrameStride(20), 1);
  assert.equal(C.handFrameStride(50), 2);
  assert.equal(C.handFrameStride(120), 3);
});

// ---------------------------------------------------------------------------
// Sztuczna dłoń: nadgarstek na dole, palce do góry (współrzędne 0..1).
function hand({ fingers = 'open', pinch = false } = {}) {
  const lm = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  lm[0] = { x: 0.5, y: 0.8 };
  const cols = [0.44, 0.48, 0.52, 0.56];               // wskazujący..mały
  const base = [5, 9, 13, 17];
  cols.forEach((x, i) => {
    const b = base[i];
    lm[b] = { x, y: 0.6 };                              // MCP
    if (fingers === 'open') {
      lm[b + 1] = { x, y: 0.5 }; lm[b + 2] = { x, y: 0.45 }; lm[b + 3] = { x, y: 0.4 };
    } else {                                            // zgięte do dłoni
      lm[b + 1] = { x, y: 0.54 }; lm[b + 2] = { x, y: 0.6 }; lm[b + 3] = { x, y: 0.65 };
    }
  });
  // kciuk w bok
  lm[1] = { x: 0.42, y: 0.75 }; lm[2] = { x: 0.37, y: 0.68 }; lm[3] = { x: 0.34, y: 0.62 }; lm[4] = { x: 0.31, y: 0.57 };
  if (pinch) {
    // wskazujący lekko zgięty, czubek przy czubku kciuka
    lm[6] = { x: 0.42, y: 0.52 }; lm[7] = { x: 0.40, y: 0.49 }; lm[8] = { x: 0.385, y: 0.50 };
    lm[4] = { x: 0.375, y: 0.505 };
  }
  return lm;
}

test('gesty: rozpoznanie otwartej dłoni, pięści i szczypnięcia', () => {
  const m = C.handMetrics(hand({ fingers: 'open' }));
  assert.equal(C.classifyPose(m, false), 'open');
  const f = C.handMetrics(hand({ fingers: 'fist' }));
  assert.equal(C.classifyPose(f, false), 'fist');
  const p = C.handMetrics(hand({ fingers: 'fist', pinch: true }));
  assert.ok(p.pinch < C.GESTURE.PINCH_ON, `pinch ratio ${p.pinch}`);
  assert.ok(p.indexRatio >= C.GESTURE.PINCH_INDEX_MIN, `index ratio ${p.indexRatio}`);
});

test('gesty: pięść nie jest szczypnięciem, nawet gdy kciuk dotyka palca', () => {
  const lm = hand({ fingers: 'fist' });
  lm[4] = { ...lm[8] };            // kciuk na zwiniętym wskazującym
  const t = new C.GestureTracker();
  const r = t.update(lm);
  assert.equal(r.pinchStart, false);
});

test('gesty: histereza szczypnięcia (włącz < 0,28, wyłącz > 0,42)', () => {
  const t = new C.GestureTracker({ ...C.GESTURE, POSE_FRAMES: 1, CURSOR_SMOOTH: 1 });
  // Ustawiamy kciuk tak, by stosunek pinch miał zadaną wartość.
  const withRatio = (ratio) => {
    const lm = hand({ fingers: 'fist', pinch: true });
    const ref = C.handMetrics(lm).ref;
    lm[4] = { x: lm[8].x - ratio * ref, y: lm[8].y };
    return lm;
  };
  const seq = [0.5, 0.3, 0.25, 0.35, 0.41, 0.45, 0.3].map((r) => t.update(withRatio(r)));
  assert.deepEqual(seq.map((s) => s.pinchStart), [false, false, true, false, false, false, false]);
  assert.deepEqual(seq.map((s) => s.pinchEnd), [false, false, false, false, false, true, false]);
  assert.deepEqual(seq.map((s) => s.pose === 'pinch'), [false, false, true, true, true, false, false]);
});

test('gesty: zniknięcie dłoni kończy szczypnięcie', () => {
  const t = new C.GestureTracker();
  t.update(hand({ fingers: 'fist', pinch: true }));
  const r = t.update(null);
  assert.equal(r.pinchEnd, true);
  assert.equal(r.cursor, null);
});

test('gesty: poza musi się utrzymać POSE_FRAMES klatek', () => {
  const t = new C.GestureTracker({ ...C.GESTURE, POSE_FRAMES: 3 });
  const open = hand({ fingers: 'open' });
  assert.equal(t.update(open).pose, 'none');
  assert.equal(t.update(open).pose, 'none');
  assert.equal(t.update(open).pose, 'open');
});

test('gesty: odległości liczone w pikselach (obraz nie jest kwadratem)', () => {
  const m1 = C.handMetrics(hand(), 1, 1);
  const m2 = C.handMetrics(hand(), 480, 640);
  assert.notEqual(m1.pinch.toFixed(4), m2.pinch.toFixed(4));
});

test('przytrzymanie: odpala raz po czasie, potem czeka na puszczenie', () => {
  const h = new C.HoldTimer(1000, 200);
  assert.equal(h.update('open', 0).progress, 0);
  near(h.update('open', 500).progress, 0.5);
  const r = h.update('open', 1000);
  assert.equal(r.fired, true);
  assert.equal(h.update('open', 1500).fired, false, 'nie odpala drugi raz');
  h.update(null, 1800);              // puszczone dłużej niż łaska
  h.update('open', 1900);
  assert.equal(h.update('open', 2900).fired, true, 'po puszczeniu znów działa');
});

test('przytrzymanie: krótka przerwa (łaska) nie zeruje, zmiana klucza zeruje', () => {
  const h = new C.HoldTimer(1000, 200);
  h.update('fist:a', 0);
  h.update('fist:a', 500);
  h.update(null, 600);               // 100 ms bez pozy (łaska = 200 ms)
  near(h.update('fist:a', 700).progress, 0.7);
  near(h.update('fist:b', 800).progress, 0, 1e-9);
});

// ---------------------------------------------------------------------------
test('normalizacja: bez ogonków, małe litery, bez interpunkcji', () => {
  assert.equal(C.normalize('Gdzie JEST łyżka?'), 'gdzie jest lyzka');
  assert.equal(C.normalize('Żółć, ąę!  ŚĆŃŹ'), 'zolc ae scnz');
});

test('słowo wybudzające: warianty', () => {
  for (const w of ['Monday', 'mondej', 'Mandej', 'Jarvis', 'jarwis', 'Dżarwis', 'dżarvis', 'man dej']) {
    assert.equal(C.parseUtterance(w).wake, true, w);
  }
  assert.equal(C.parseUtterance('poniedziałek').wake, false);
});

test('samo słowo wybudzające uzbraja, bez niego cisza', () => {
  assert.deepEqual(C.parseUtterance('Monday'), { wake: true, command: null });
  assert.deepEqual(C.parseUtterance('zapisz kubek'), { wake: false, command: null });
  assert.equal(C.parseUtterance('zapisz kubek', true).command.type, 'save');
});

test('komendy: typy i argumenty', () => {
  const p = (t) => C.parseUtterance(t).command;
  assert.deepEqual(p('Monday zapisz Kubek Ani'), { type: 'save', arg: 'Kubek Ani' });
  assert.deepEqual(p('Monday zapisz'), { type: 'save' });
  assert.deepEqual(p('Monday, zapisz to jako Mój Kubek.'), { type: 'save', arg: 'Mój Kubek' });
  assert.deepEqual(p('Monday nazwij Żółta Łyżka'), { type: 'rename', arg: 'Żółta Łyżka' });
  assert.deepEqual(p('Monday zmień nazwę na Laptop służbowy'), { type: 'rename', arg: 'Laptop służbowy' });
  assert.deepEqual(p('Monday notatka podlać we wtorek'), { type: 'note', arg: 'podlać we wtorek' });
  assert.deepEqual(p('Monday dodaj notatkę: ważne'), { type: 'note', arg: 'ważne' });
  assert.deepEqual(p('Monday co to'), { type: 'what' });
  assert.deepEqual(p('Monday co to jest?'), { type: 'what' });
  assert.deepEqual(p('Monday gdzie są moje klucze?'), { type: 'where', arg: 'klucze' });
  assert.deepEqual(p('Monday gdzie jest Pilot'), { type: 'where', arg: 'Pilot' });
  assert.deepEqual(p('Monday gdzie jestem'), { type: 'where', arg: 'jestem' }); // "gdzie" + reszta
  assert.deepEqual(p('Monday pokój Kuchnia'), { type: 'room', arg: 'Kuchnia' });
  assert.deepEqual(p('Monday przejdź do pokoju sypialnia'), { type: 'room', arg: 'sypialnia' });
  assert.deepEqual(p('Monday pokaż mapę'), { type: 'mapShow' });
  assert.deepEqual(p('Monday ukryj mapę'), { type: 'mapHide' });
  assert.deepEqual(p('Monday usuń'), { type: 'delete' });
  assert.deepEqual(p('Monday usuń to'), { type: 'delete' });
  assert.deepEqual(p('Monday usuń klucze'), { type: 'delete', arg: 'klucze' });
  assert.deepEqual(p('Monday lista'), { type: 'list' });
  assert.deepEqual(p('Monday co zapisałeś'), { type: 'list' });
  assert.deepEqual(p('Monday pomoc'), { type: 'help' });
});

test('komendy: usuń dane (wszystko) i potwierdzenie', () => {
  const p = (t, armed = false) => C.parseUtterance(t, armed).command;
  assert.deepEqual(p('Monday usuń dane'), { type: 'wipe' });
  assert.deepEqual(p('Monday, usuń wszystkie dane!'), { type: 'wipe' });
  assert.deepEqual(p('Monday wyczyść pamięć'), { type: 'wipe' });
  assert.deepEqual(p('Monday zapomnij wszystko'), { type: 'wipe' });
  assert.deepEqual(p('Monday usuń kubek'), { type: 'delete', arg: 'kubek' }, 'zwykłe usuwanie bez zmian');
  assert.deepEqual(p('Monday usuń danego'), { type: 'delete', arg: 'danego' }, 'tylko całe słowo "dane"');
  // odpowiedź po pytaniu "na pewno?" — nasłuch jest uzbrojony, więc bez "Monday"
  assert.deepEqual(p('tak', true), { type: 'confirm' });
  assert.deepEqual(p('Tak, na pewno.', true), { type: 'confirm' });
  assert.deepEqual(p('nie', true), { type: 'cancel' });
  assert.deepEqual(p('anuluj', true), { type: 'cancel' });
  assert.deepEqual(p('takie tam', true).type, 'unknown', 'tylko całe słowo "tak"');
});

test('komendy: usuń dane — warianty rozpoznawania mowy', () => {
  const p = (t) => C.parseUtterance(t).command;
  for (const t of ['Monday usuń te dane', 'Monday usuń danie', 'Monday usuń Dany', 'Monday usunąć dane',
    'Monday usuń wszystkie pinezki', 'Monday skasować dane', 'Monday wykasuj dane', 'Monday usuń swoje dane']) {
    assert.deepEqual(p(t), { type: 'wipe' }, t);
  }
  assert.deepEqual(p('Monday usunąć kubek'), { type: 'delete', arg: 'kubek' });
  // gdy pierwsza wersja to "usuń danie" (zwykłe usuwanie), a inna to "usuń dane"
  assert.equal(C.pickAlternative(['Monday usuń Danka', 'Monday usuń dane']).command.type, 'wipe');
  // zwykłe usuwanie bez wersji "dane" zostaje zwykłym usuwaniem
  assert.deepEqual(C.pickAlternative(['Monday usuń kubek', 'Monday usuń kubka']).command, { type: 'delete', arg: 'kubek' });
});

test('wersja plików: index.html i import core.js w app.js mają ten sam numer', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  const v1 = html.match(/app\.js\?v=(\w+)/)?.[1];
  const v2 = app.match(/core\.js\?v=(\w+)/)?.[1];
  assert.ok(v1, 'brak ?v= w index.html');
  assert.equal(v1, v2);
});

test('komendy: brak wymaganego argumentu', () => {
  assert.deepEqual(C.parseUtterance('Monday gdzie jest').command, { type: 'where', missingArg: true });
  assert.deepEqual(C.parseUtterance('Monday nazwij').command, { type: 'rename', missingArg: true });
});

test('komendy: wypełniacze i słowo wybudzające w środku zdania', () => {
  assert.deepEqual(C.parseUtterance('hej Monday proszę pokaż mapę').command, { type: 'mapShow' });
  assert.deepEqual(C.parseUtterance('ok Jarvis, zapisz klucze proszę').command, { type: 'save', arg: 'klucze' });
});

test('komendy: nieznana → unknown z tekstem', () => {
  assert.deepEqual(C.parseUtterance('Monday zatańcz').command, { type: 'unknown', text: 'zatańcz' });
});

test('wybór alternatywy rozpoznania', () => {
  const r = C.pickAlternative(['mondej zapisz kubek', 'monday zapisz kubek', 'man day zapisz kubek']);
  assert.equal(r.wake, true);
  assert.equal(r.command.type, 'save');
  const r2 = C.pickAlternative(['jakiś szum', 'Monday lista']);
  assert.equal(r2.command.type, 'list');
  assert.deepEqual(C.pickAlternative(['jakiś szum']), { wake: false, command: null });
});

// ---------------------------------------------------------------------------
test('odpowiedzi po polsku', () => {
  assert.equal(C.directionPhrase(0), 'przed tobą');
  assert.equal(C.directionPhrase(90), 'po prawej');
  assert.equal(C.directionPhrase(-90), 'po lewej');
  assert.equal(C.directionPhrase(45), 'z przodu po prawej');
  assert.equal(C.directionPhrase(-135), 'z tyłu po lewej');
  assert.equal(C.directionPhrase(180), 'za tobą');
  assert.equal(C.distancePhrase(0.5), 'mniej niż metr');
  assert.equal(C.distancePhrase(1.1), 'około metra');
  assert.equal(C.distancePhrase(1.6), 'około półtora metra');
  assert.equal(C.distancePhrase(2.1), 'około 2 metrów');
  assert.equal(C.distancePhrase(2.4), 'około 2,5 metra');
  assert.equal(C.fmtDist(1.234), '1,2 m');
  assert.equal(C.whereAnswer({ name: 'klucze', bearing: 100, elev: 0, dist: 2 }, 10), 'klucze: po prawej, około 2 metrów.');
  assert.equal(C.joinPl(['a', 'b', 'c']), 'a, b i c');
  assert.equal(C.labelPl('cup'), 'kubek');
  assert.equal(C.labelPl('giraffe'), 'giraffe'); // spoza słownika → po angielsku
});

// ---------------------------------------------------------------------------
test('pokoje i pinezki', () => {
  const s = C.createState();
  const p1 = C.addPin(s, { label: 'cup', bearing: 10, elev: 0, dist: 1 });
  assert.equal(p1.name, 'kubek');
  const { created } = C.switchRoom(s, 'Kuchnia');
  assert.equal(created, true);
  C.addPin(s, { label: 'remote', name: 'Pilot od TV', bearing: 200, elev: -10, dist: 2 });
  assert.equal(C.switchRoom(s, 'kuchnia').created, false, 'ta sama nazwa bez wielkich liter');
  assert.equal(C.switchRoom(s, 'kuchni').created, false, 'odmiana też trafia');
  assert.equal(s.rooms.length, 2);
  assert.equal(C.currentRoom(s).name, 'Kuchnia');

  // szukanie w innych pokojach, z odmianą
  const hits = C.findPins(s, 'kubka');
  assert.equal(hits[0].pin.id, p1.id);
  assert.equal(hits[0].here, false);
  assert.equal(C.findPins(s, 'pilota')[0].pin.name, 'Pilot od TV');
  assert.equal(C.findPins(s, 'lodówka').length, 0);

  assert.equal(C.getPin(s, p1.id).room.name, 'pokój 1');
  assert.equal(C.removePin(s, p1.id).id, p1.id);
  assert.equal(C.getPin(s, p1.id), null);
});

test('duplikaty: ta sama klasa w tym samym kierunku', () => {
  const pins = [{ label: 'cup', bearing: 358, elev: 0 }];
  assert.ok(C.findNearbyPin(pins, 3, 2, 'cup'));
  assert.equal(C.findNearbyPin(pins, 30, 0, 'cup'), null);
  assert.equal(C.findNearbyPin(pins, 0, 0, 'bottle'), null);
});

test('wczytywanie z localStorage: śmieci odrzucone, dobre dane zachowane', () => {
  assert.equal(C.sanitizeState(null), null);
  assert.equal(C.sanitizeState({ rooms: 'x' }), null);
  const s = C.createState();
  C.addPin(s, { label: 'cup', bearing: 10, elev: 0, dist: 1 });
  const back = C.sanitizeState(JSON.parse(JSON.stringify(s)));
  assert.deepEqual(back, s);
  const dirty = { rooms: [{ id: 'r', name: 'x', pins: [{ id: 'p', bearing: 'zła', elev: 0 }, { id: 'q', bearing: 370, elev: 5, dist: 99 }] }], currentRoomId: 'nie ma' };
  const clean = C.sanitizeState(dirty);
  assert.equal(clean.currentRoomId, 'r');
  assert.equal(clean.rooms[0].pins.length, 1);
  assert.equal(clean.rooms[0].pins[0].bearing, 10);
  assert.equal(clean.rooms[0].pins[0].dist, 8);
});
