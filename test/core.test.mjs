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

test('komendy: reset (wszystkie dane) i potwierdzenie', () => {
  const p = (t, armed = false) => C.parseUtterance(t, armed).command;
  for (const t of ['Monday reset', 'Monday, reset!', 'Monday resetuj', 'Monday zresetuj wszystko', 'Monday Reset danych', 'Monday riset']) {
    assert.deepEqual(p(t), { type: 'wipe' }, t);
  }
  // "usuń dane" to już zwykłe usuwanie pinezki
  assert.deepEqual(p('Monday usuń dane'), { type: 'delete', arg: 'dane' });
  assert.deepEqual(p('Monday usuń kubek'), { type: 'delete', arg: 'kubek' });
  assert.equal(p('Monday resetka').type, 'unknown', 'tylko całe słowo');
  // sam "reset" bez "Monday" nic nie robi
  assert.deepEqual(C.parseUtterance('reset'), { wake: false, command: null });
  // wśród wersji rozpoznania wygrywa reset
  assert.equal(C.pickAlternative(['Monday rest', 'Monday reset']).command.type, 'wipe');
  assert.equal(C.pickAlternative(['Monday usuń kubek', 'Monday reset']).command.type, 'wipe');
  // odpowiedź po pytaniu "na pewno?" — nasłuch jest uzbrojony, więc bez "Monday"
  assert.deepEqual(p('tak', true), { type: 'confirm' });
  assert.deepEqual(p('Tak, na pewno.', true), { type: 'confirm' });
  assert.deepEqual(p('nie', true), { type: 'cancel' });
  assert.deepEqual(p('anuluj', true), { type: 'cancel' });
  assert.deepEqual(p('takie tam', true).type, 'unknown', 'tylko całe słowo "tak"');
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

// ---------------------------------------------------------------------------
// Gesty z siecią neuronową: świadome gesty, a nie "dłoń leży w kadrze"

const ml = (name, score = 0.9) => ({ name, score });

test('gesty (sieć): nazwy MediaPipe → pozy, niska pewność = inna', () => {
  const m = C.handMetrics(hand({ fingers: 'open' }));
  assert.equal(C.classifyPose(m, false, C.GESTURE, ml('Victory')), 'victory');
  assert.equal(C.classifyPose(m, false, C.GESTURE, ml('Thumb_Down')), 'thumbDown');
  assert.equal(C.classifyPose(m, false, C.GESTURE, ml('Open_Palm')), 'open');
  assert.equal(C.classifyPose(m, false, C.GESTURE, ml('Victory', 0.4)), 'other');
  assert.equal(C.classifyPose(m, false, C.GESTURE, null), 'other');
  assert.equal(C.classifyPose(m, true, C.GESTURE, ml('Victory')), 'pinch');
});

test('gesty (zapas bez sieci): dwa palce = victory', () => {
  const lm = hand({ fingers: 'fist' });
  for (const b of [5, 9]) { const x = lm[b].x; lm[b + 1] = { x, y: 0.5 }; lm[b + 2] = { x, y: 0.45 }; lm[b + 3] = { x, y: 0.4 }; }
  assert.equal(C.classifyPose(C.handMetrics(lm), false), 'victory');
});

/** Podaje ciąg (gest sieci, czas trwania) co 50 ms; zwraca odpalone akcje. */
function runGestures(steps, ctx = {}) {
  const t = new C.GestureTracker();
  const a = new C.GestureActions();
  const fired = [];
  let now = 0;
  for (const [name, ms] of steps) {
    for (let k = 0; k < ms; k += 50, now += 50) {
      const g = name ? t.update(hand({ fingers: 'open' }), 1, 1, ml(name)) : t.update(null);
      const r = a.update(name ? g : null, now, ctx);
      if (r.fire) fired.push(r.fire);
    }
  }
  return fired;
}

test('gesty: nieruchoma otwarta dłoń przez 5 s nic nie robi', () => {
  assert.deepEqual(runGestures([['Open_Palm', 5000]]), []);
});

test('gesty: dłoń, która wjeżdża do kadru już jako ✌, nie otwiera mapy', () => {
  assert.deepEqual(runGestures([['Victory', 3000]]), []);
  assert.deepEqual(runGestures([[null, 300], ['Victory', 3000]]), []);
});

test('gesty: inna poza → ✌ przytrzymane 0,8 s → mapa, raz', () => {
  assert.deepEqual(runGestures([['None', 400], ['Victory', 3000]]), ['map']);
  // za krótko
  assert.deepEqual(runGestures([['None', 400], ['Victory', 500], ['None', 500]]), []);
  // dwa razy świadomie = dwa przełączenia
  assert.deepEqual(runGestures([['None', 400], ['Victory', 1200], ['None', 500], ['Victory', 1200]]), ['map', 'map']);
});

test('gesty: 👎 usuwa tylko, gdy jest cel; 👍 potwierdza tylko, gdy Monday czeka', () => {
  assert.deepEqual(runGestures([['None', 400], ['Thumb_Down', 2000]]), []);
  assert.deepEqual(runGestures([['None', 400], ['Thumb_Down', 2000]], { deleteKey: 'del:p1' }), ['delete']);
  assert.deepEqual(runGestures([['None', 400], ['Thumb_Up', 2000]]), []);
  assert.deepEqual(runGestures([['None', 400], ['Thumb_Up', 2000]], { confirmPending: true }), ['confirm']);
});

test('gesty: dłoń pojawiająca się już ściśnięta nie "klika"', () => {
  const t = new C.GestureTracker({ ...C.GESTURE, CURSOR_SMOOTH: 1 });
  const pinched = hand({ fingers: 'fist', pinch: true });
  assert.equal(t.update(pinched, 1, 1, ml('None')).pinchStart, false);
  t.update(hand({ fingers: 'open' }), 1, 1, ml('Open_Palm'));
  assert.equal(t.update(pinched, 1, 1, ml('None')).pinchStart, true);
});

// ---------------------------------------------------------------------------
// Śledzenie obiektów

const W = 640, H = 480;
/** Ramka obiektu, który w świecie jest w kierunku (bearing, elev), widziana przez kamerę (yaw, pitch). */
function detAt(label, bearing, elev, cam, size = 80, score = 0.8) {
  const p = C.projectDirection(bearing, elev, cam.yaw, cam.pitch, W, H);
  return { label, score, x: p.x - size / 2, y: p.y - size * 0.75, w: size, h: size * 1.5 };
}
const cam0 = { yaw: 100, pitch: 0, w: W, h: H };

test('śledzenie: ten sam obiekt w kolejnych detekcjach = jeden ślad z numerem', () => {
  const tr = new C.Tracker();
  let now = 0;
  const ids = new Set();
  for (let i = 0; i < 6; i++, now += 500) {
    tr.update([detAt('person', 100 + (i % 2) * 0.5, 0, cam0)], cam0, now);
    for (const t of tr.confirmed) ids.add(t.id);
  }
  assert.equal(tr.tracks.length, 1);
  assert.equal(ids.size, 1);
  assert.equal(tr.tracks[0].num, 1);
});

test('śledzenie: pojedyncza fałszywa detekcja nigdy się nie pokazuje', () => {
  const tr = new C.Tracker();
  tr.update([detAt('cup', 90, 0, cam0)], cam0, 0);
  assert.equal(tr.confirmed.length, 0);
  tr.update([], cam0, 3000);
  assert.equal(tr.tracks.length, 0);
});

test('śledzenie: obrót telefonu nie tworzy nowego obiektu (ślady są w kierunkach świata)', () => {
  const tr = new C.Tracker();
  let now = 0;
  for (const yaw of [100, 100, 108, 116, 124]) {
    const cam = { ...cam0, yaw };
    tr.update([detAt('cup', 110, -5, cam, 40)], cam, now);
    now += 400;
  }
  assert.equal(tr.tracks.length, 1);
  assert.ok(Math.abs(C.angleDiff(tr.tracks[0].bearing, 110)) < 0.5);
});

test('śledzenie: dwie osoby obok siebie = dwa ślady, numery 1 i 2', () => {
  const tr = new C.Tracker();
  for (let now = 0; now < 2000; now += 500) {
    tr.update([detAt('person', 90, 0, cam0, 90), detAt('person', 110, 0, cam0, 90)], cam0, now);
  }
  assert.equal(tr.confirmed.length, 2);
  assert.deepEqual(tr.confirmed.map((t) => t.num).sort(), [1, 2]);
});

test('śledzenie: dziura w detekcji (1 s) nie gubi obiektu, 3+ s w kadrze — gubi', () => {
  const tr = new C.Tracker();
  tr.update([detAt('cup', 100, 0, cam0, 40)], cam0, 0);
  tr.update([detAt('cup', 100, 0, cam0, 40)], cam0, 400);
  const id = tr.tracks[0].id;
  tr.update([], cam0, 1400);
  tr.update([detAt('cup', 100.5, 0, cam0, 40)], cam0, 1800);
  assert.equal(tr.tracks[0].id, id);
  tr.update([], cam0, 5000);
  assert.equal(tr.tracks.length, 0);
});

test('śledzenie: obiekt poza kadrem jest pamiętany i wraca z tym samym numerem', () => {
  const tr = new C.Tracker();
  tr.update([detAt('chair', 100, -10, cam0, 120)], cam0, 0);
  tr.update([detAt('chair', 100, -10, cam0, 120)], cam0, 500);
  const id = tr.tracks[0].id;
  const away = { ...cam0, yaw: 220 };           // odwracamy się
  tr.update([], away, 10000);
  tr.update([], away, 30000);
  assert.equal(tr.tracks.length, 1, 'zaparkowany, nie usunięty');
  tr.update([detAt('chair', 101, -10, cam0, 120)], cam0, 31000);
  assert.equal(tr.tracks.length, 1);
  assert.equal(tr.tracks[0].id, id);
});

test('śledzenie: osoba idąca w bok zostaje tym samym śladem (prędkość)', () => {
  const tr = new C.Tracker();
  let b = 80;
  for (let now = 0; now <= 4000; now += 500, b += 6) {   // 12°/s
    tr.update([detAt('person', b, 0, cam0, 70)], cam0, now);
  }
  assert.equal(tr.tracks.length, 1);
  assert.ok(tr.tracks[0].vb > 5, `prędkość ${tr.tracks[0].vb}`);
});

test('śledzenie: klasa z głosowania (raz "wazon" nie zmienia kubka)', () => {
  const tr = new C.Tracker();
  const seq = ['cup', 'cup', 'vase', 'cup'];
  seq.forEach((l, i) => tr.update([detAt(l, 100, 0, cam0, 40)], cam0, i * 400));
  assert.equal(tr.tracks.length, 1);
  assert.equal(tr.tracks[0].label, 'cup');
});

test('śledzenie: dwa ślady tej samej osoby w jednym miejscu łączą się w jeden', () => {
  const tr = new C.Tracker({ ...C.TRACK, GATE_MIN_DEG: 0.1, GATE_SIZE: 0.01 }); // celowo za ciasno → powstanie drugi ślad
  tr.update([detAt('person', 100, 0, cam0, 90)], cam0, 0);
  tr.update([detAt('person', 101, 0, cam0, 90)], cam0, 400);
  tr.update([detAt('person', 101, 0, cam0, 90)], cam0, 800);
  assert.equal(tr.tracks.length, 1);
});

// Sztuczne "wyglądy": wektory podobne (ta sama osoba) i różne.
function vec(seed, noise = 0) {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647) - 0.5;
  const v = Array.from({ length: 64 }, rnd);
  let n = seed + 1;
  return Float32Array.from(v, (x) => x + noise * (((n = (n * 48271) % 2147483647) / 2147483647) - 0.5));
}

test('wygląd: pakowanie do tekstu zachowuje podobieństwo', () => {
  const v = vec(7);
  const back = C.unpackEmbedding(C.packEmbedding(v));
  assert.ok(C.cosineSim(v, back) > 0.995);
  assert.ok(C.cosineSim(vec(7), vec(7, 0.3)) > 0.8);
  assert.ok(C.cosineSim(vec(7), vec(99)) < 0.4);
  assert.equal(C.unpackEmbedding('###'), null);
});

test('wygląd: osoba wychodzi i wraca → ten sam numer (re-identyfikacja)', () => {
  const tr = new C.Tracker();
  const a = (now, b = 100) => tr.update([detAt('person', b, 0, cam0, 90)], cam0, now);
  a(0); a(500);
  const first = tr.tracks[0];
  tr.setEmbedding(first, vec(5), 500);
  first.name = 'Ania';
  tr.update([], cam0, 4000);                     // wyszła (w kadrze, niewidziana > LOST_MS)
  assert.equal(tr.tracks.length, 0);
  assert.equal(tr.lost.length, 1);
  a(20000, 60); a(20500, 60);                     // wraca w innym miejscu
  const back = tr.tracks[0];
  const r = tr.setEmbedding(back, vec(5, 0.2), 20500);
  assert.ok(r.reid);
  assert.equal(back.id, first.id);
  assert.equal(back.num, 1);
  assert.equal(back.name, 'Ania');
});

test('wygląd: inna osoba w tym samym miejscu nie dostaje cudzego imienia', () => {
  const tr = new C.Tracker();
  const a = (now) => tr.update([detAt('person', 100, 0, cam0, 90)], cam0, now);
  a(0); a(500);
  tr.setEmbedding(tr.tracks[0], vec(5), 500);
  tr.tracks[0].name = 'Ania';
  tr.update([], cam0, 4000);
  a(6000); a(6500);
  const r = tr.setEmbedding(tr.tracks[0], vec(42), 6500);
  assert.equal(r.reid, undefined);
  assert.equal(tr.tracks[0].name, null);
});

test('wygląd: rozpoznanie zapamiętanej osoby i dopasowanie pinezki', () => {
  const people = [{ id: 'o1', name: 'Ania', vecs: [vec(5)] }, { id: 'o2', name: 'Bartek', vecs: [vec(6)] }];
  assert.equal(C.identifyPerson(vec(5, 0.2), people)?.person.name, 'Ania');
  assert.equal(C.identifyPerson(vec(77), people), null);

  const pins = [
    { id: 'p1', label: 'cup', bearing: 100, elev: 0, emb: 'x' },
    { id: 'p2', label: 'cup', bearing: 200, elev: 0 },
  ];
  const track = { label: 'cup', bearing: 103, elev: 1, emb: vec(5) };
  assert.equal(C.matchPinForTrack(track, pins, () => vec(5, 0.2))?.id, 'p1');
  assert.equal(C.matchPinForTrack(track, pins, () => vec(31)), null, 'inny kubek w tym samym miejscu');
  assert.equal(C.matchPinForTrack({ ...track, label: 'bottle' }, pins), null);
});

test('osoby: zapamiętywanie próbek, szukanie po imieniu, nazwy śladów', () => {
  const s = C.createState();
  const p = C.addPersonSample(s, 'Ania', C.packEmbedding(vec(5)));
  C.addPersonSample(s, 'ania', C.packEmbedding(vec(5, 0.2)));
  assert.equal(s.people.length, 1);
  assert.equal(p.embs.length, 2);
  for (let i = 0; i < 20; i++) C.addPersonSample(s, 'Ania', C.packEmbedding(vec(i)));
  assert.equal(p.embs.length, C.TRACK.PERSON_SAMPLES);
  assert.equal(C.findPerson(s, 'Anię')?.id, p.id);
  assert.equal(C.findPerson(s, 'Bartek'), null);

  assert.equal(C.trackName({ label: 'person', num: 2, name: null }), 'osoba 2');
  assert.equal(C.trackName({ label: 'person', num: 2, name: 'Ania' }), 'Ania');
  assert.equal(C.trackName({ label: 'cup', num: 1, name: null }, 'kubek Ani'), 'kubek Ani');
  assert.equal(C.trackName({ label: 'cup', num: 3, name: null }), 'kubek');
  assert.equal(C.sceneSummary(['Ania', 'osoba 2', 'kubek']), 'Widzę: Ania, osoba 2 i kubek.');
  assert.equal(C.sceneSummary([]), 'Nic tu nie rozpoznaję.');
});

test('komendy: osoby (to jest / kto to / zapomnij)', () => {
  const p = (t) => C.parseUtterance(t).command;
  assert.deepEqual(p('Monday, to jest Ania'), { type: 'person', arg: 'Ania' });
  assert.deepEqual(p('Monday poznaj Bartka'), { type: 'person', arg: 'Bartka' });
  assert.deepEqual(p('Monday, to jest'), { type: 'person', missingArg: true });
  assert.equal(p('Monday, kto to jest?').type, 'who');
  assert.equal(p('Monday, co to jest?').type, 'what');
  assert.deepEqual(p('Monday, zapomnij Anię'), { type: 'forget', arg: 'Anię' });
});

test('pamięć: osoby i wygląd pinezek przechodzą przez wczytywanie', () => {
  const s = C.createState();
  C.addPersonSample(s, 'Ania', C.packEmbedding(vec(5)));
  C.addPin(s, { label: 'cup', bearing: 10, elev: 0, dist: 1, emb: C.packEmbedding(vec(3)) });
  const back = C.sanitizeState(JSON.parse(JSON.stringify(s)));
  assert.equal(back.people[0].name, 'Ania');
  assert.equal(back.people[0].embs.length, 1);
  assert.ok(back.rooms[0].pins[0].emb);
  const bad = C.sanitizeState({ ...JSON.parse(JSON.stringify(s)), people: [{ id: 1 }, { id: 'x', name: 'Z', embs: ['<script>'] }] });
  assert.deepEqual(bad.people, []);
  assert.deepEqual(C.sanitizeState({ rooms: s.rooms }).people, []);
});

test('słowo wybudzające: rozmyte dopasowanie dla lokalnego rozpoznawania', () => {
  const w = (t) => C.parseUtterance(t).wake;
  assert.equal(w('madej pomoc'), true);
  assert.equal(w('mondey lista'), true);
  assert.equal(w('man dej pomoc'), true);
  assert.equal(w('model lista'), false, 'zwykłe słowo "model" to nie Monday');
  assert.equal(w('monika pomoc'), false);
  assert.equal(w('daj pomoc'), false);
  assert.equal(C.editDistance('kot', 'kat'), 1);
  assert.equal(C.editDistance('', 'abc'), 3);
});

test('komendy: przełączanie silnika mowy', () => {
  const p = (t) => C.parseUtterance(t).command?.type;
  assert.equal(p('Monday, mowa Google'), 'voiceGoogle');
  assert.equal(p('Monday, rozpoznawanie przez google'), 'voiceGoogle');
  assert.equal(p('Monday, mowa lokalna'), 'voiceLocal');
  assert.equal(p('Monday, mowa offline'), 'voiceLocal');
});
