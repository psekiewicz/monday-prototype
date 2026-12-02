# Monday

Prototyp asystenta AR w przeglądarce telefonu. Kamera widzi obiekty, dłoń steruje
gestami, telefon wie, w którą stronę patrzysz, a głosem pytasz „Monday, gdzie są klucze?”.
Wszystko w jednej stronie, bez backendu, bez bundlera i bez kluczy API.

Interfejs udaje docelowe okulary AR: cienkie linie, małe etykiety, żadnych paneli.

## Pliki

| plik | co robi |
|---|---|
| `index.html` | wygląd: elementy HUD-u, style, ekran startowy |
| `core.js` | czyste funkcje (kąty, rzutowanie, gesty, komendy, pokoje). **Na górze są progi do strojenia.** |
| `app.js` | przeglądarka: kamera, czujniki, MediaPipe, rysowanie, dotyk, mowa |
| `test/core.test.mjs` | testy `core.js` w Node |

## Uruchomienie

Kamera, mikrofon i czujniki działają tylko przez HTTPS (albo na `localhost`).

Na komputerze (bez czujników: strzałki ←→↑↓ udają obrót, `m` przełącza mapę):

```bash
python3 -m http.server 8000
```

Potem otwórz `http://localhost:8000`.

Testy i sprawdzenie składni (Node 18+):

```bash
npm run check
```

W konsoli przeglądarki możesz „mówić” bez mikrofonu: `monday.say('Monday, gdzie jest kubek')`.

## Wdrożenie na GitHub Pages (psekiewicz.github.io/jarvis/)

1. Sklonuj repozytorium strony:

   ```bash
   git clone https://github.com/psekiewicz/psekiewicz.github.io.git
   ```

2. Skopiuj trzy pliki do podkatalogu `jarvis` (z katalogu, w którym jest ten projekt):

   ```bash
   mkdir -p psekiewicz.github.io/jarvis && cp index.html core.js app.js psekiewicz.github.io/jarvis/
   ```

3. Wyślij zmiany:

   ```bash
   cd psekiewicz.github.io && git add jarvis && git commit -m "Monday: prototyp" && git push
   ```

4. W repozytorium na GitHubie: **Settings → Pages → Build and deployment → Deploy from a branch**,
   gałąź `main`, katalog `/ (root)`. Dla repozytorium `<login>.github.io` zwykle jest to już włączone.
5. Po minucie-dwóch strona działa pod `https://psekiewicz.github.io/jarvis/`.

Wszystkie ścieżki w kodzie są względne (`./app.js`, `./core.js`), więc podkatalog nie wymaga zmian.

**Przy każdej zmianie podbij numer wersji** w `index.html` (`app.js?v=…`) i w pierwszej linii `app.js`
(`core.js?v=…`). GitHub Pages pozwala telefonowi trzymać stare pliki do 10 minut. Nowy numer wymusza
pobranie świeżych plików. Test `npm test` sprawdza, czy oba numery się zgadzają.

## Gdy nie prosi o kamerę

Po dotknięciu „dotknij” strona prosi o kamerę. Jeśli się nie uda, ekran startowy zostaje i pisze, co jest nie tak.
Kolejne dotknięcie to ponowna próba. Najczęstsze przyczyny:

- **Kamera była kiedyś zablokowana dla tej strony.** Chrome już nie pyta, tylko od razu odmawia. Kliknij ikonkę
  obok adresu (albo ⋮ → Ustawienia → Ustawienia witryn → Kamera) i zezwól dla `psekiewicz.github.io`.
- **Chrome nie ma dostępu do aparatu w Androidzie:** Ustawienia → Aplikacje → Chrome → Uprawnienia → Aparat.
- **Strona otwarta w podglądzie innej aplikacji** (Messenger, Gmail, Facebook). Te przeglądarki często w ogóle nie
  dają kamery, więc otwórz link w Chrome.
- **Kamera zajęta przez inną aplikację.** Zamknij aparat lub wideorozmowę.
- **Stara wersja w pamięci podręcznej.** Dodaj do adresu `?v=3`.

## Obsługa

**Start:** jedno dotknięcie. Przeglądarka zapyta o kamerę, mikrofon i (na iOS) czujniki ruchu.

**Gesty** (dłoń przed tylną kamerą):

| gest | efekt |
|---|---|
| szczypnięcie (kciuk + wskazujący) nad obiektem | zapisuje go jako pinezkę |
| szczypnięcie nad pinezką | pokazuje jej szczegóły |
| otwarta dłoń, ~1,2 s | przełącza dużą mapę |
| pięść nad pinezką, ~1 s | usuwa pinezkę (czerwony pierścień) |

Kursor to punkt między czubkiem kciuka a wskazującego. Bez dłoni kursorem jest celownik na środku ekranu.

**Dotyk** (do testów bez dłoni): dotknięcie obiektu go przypina, dotknięcie pinezki pokazuje szczegóły,
dotknięcie małej mapy ją powiększa, a dotknięcie dużej mapy ją zamyka.

**Głos:** najpierw „Monday” (działa też „Jarvis”). Samo słowo uzbraja nasłuch na 7 s (kropka robi się bursztynowa),
ale komenda może paść w tym samym zdaniu.

| komenda | przykład |
|---|---|
| zapisz [nazwa] | „Monday, zapisz kubek Ani” |
| nazwij [nazwa] | „Monday, nazwij Mruczek” (ostatnia/wybrana pinezka) |
| notatka [tekst] | „Monday, notatka podlać we wtorek” |
| co to | „Monday, co to jest?” |
| gdzie jest [nazwa] | „Monday, gdzie są moje klucze?” → „klucze: po prawej, około 2 metrów” |
| pokój [nazwa] | „Monday, pokój kuchnia” (tworzy, jeśli nie ma) |
| pokaż mapę / ukryj mapę | |
| usuń [nazwa] | „Monday, usuń” (pod kursorem albo ostatnią) |
| lista | „Monday, lista” |
| reset | „Monday, reset” → „Reset usunie pokoje…, pinezki…. Na pewno? Powiedz: tak.” → „tak” → wszystko znika, strona sama się przeładowuje i startuje (cokolwiek innego niż „tak” anuluje) |
| pomoc | „Monday, pomoc” |

## Strojenie

Wszystkie progi są na górze `core.js`:

- `GESTURE`: szczypnięcie (`PINCH_ON` 0,28 / `PINCH_OFF` 0,42, względem odległości nadgarstek → podstawa
  palca środkowego), czasy przytrzymania, wygładzanie kursora,
- `DETECT`: jak często rozpoznawać obiekty (300–1500 ms, 4 × czas ostatniej detekcji),
- `CAMERA.FOV_LONG_DEG`: założone pole widzenia (66°). Gdy odległości wychodzą systematycznie za duże albo
  za małe, popraw je tutaj,
- `CLASS_SIZE_M`: typowe rozmiary obiektów do szacowania odległości,
- `WAKE_WORDS`: warianty „Monday”. Jeśli telefon słyszy je inaczej, podłącz go do komputera, otwórz
  `chrome://inspect` i zobacz w konsoli wpisy `[mowa]`, a potem dopisz brakujący wariant.

## Ważne ograniczenia

- **Mapa jest przybliżona.** Zakładamy, że stoisz w jednym miejscu. Pinezka to kierunek plus szacowana odległość.
  Pozycji nie śledzimy, więc po przejściu przez pokój pinezki „jadą” razem z tobą.
- **Odległość** liczymy z rozmiaru ramki i typowego rozmiaru klasy. Kubek zasłonięty w połowie wyjdzie dalej, niż jest.
- **Rozpoznawanie mowy** to Web Speech API. Chrome na Androidzie zwykle wysyła dźwięk do serwerów Google
  (nie da się tego wyłączyć ze strony). Modele obrazu ściągają się z CDN, ale działają lokalnie w telefonie.
- **Telefon w pionie.** Rzutowanie pinezek nie uwzględnia obrotu wokół osi patrzenia (przechylenia na bok),
  więc przy telefonie trzymanym krzywo pinezki lekko się rozjadą.
- Detekcja działa w głównym wątku. Na słabym telefonie może to dawać krótkie przycięcia przy każdej detekcji obiektów.

## Co zostało sprawdzone

Sprawdzone automatycznie (w tym repozytorium):

- `node --check` dla `core.js` i `app.js`; 40 testów `core.js` przechodzi: kąty, kompensacja pochylenia,
  rzutowanie i jego odwrotność, `object-fit: cover`, odległość, gesty z histerezą, przytrzymania,
  parsowanie komend, odmiana nazw, pokoje, wczytywanie z pamięci,
- strona w headless Chromium z fałszywą kamerą (zdjęcie kota, psa i dłoni):
  - modele wczytują się z CDN (delegat GPU),
  - detekcja znajduje psa, kota i osobę, a landmarki dłoni działają,
  - dotknięcie przypina obiekt dokładnie w miejscu dotknięcia,
  - komendy głosowe (przez `monday.say`) i zmiana pokoju działają, a stan przetrwał przeładowanie,
  - po obrocie (sztuczne `deviceorientationabsolute`) pinezka zamienia się w strzałkę przy krawędzi,
- łańcuch gestów z podstawionymi punktami dłoni: szczypnięcie zapisuje, pięść po 1 s usuwa,
  otwarta dłoń po 1,2 s otwiera mapę i nie przełącza jej w kółko.

**Nie** sprawdzone (wymaga telefonu): prawdziwy kompas i jego kierunek, uprawnienia na Androidzie/iOS,
rozpoznawanie mowy i syntezę po polsku, wydajność na Realme Note 60, wakeLock, zachowanie GPU na Mali.

## Lista do sprawdzenia na telefonie

- [ ] Strona otwiera się z `https://psekiewicz.github.io/jarvis/`, a „dotknij” pyta o kamerę i mikrofon.
- [ ] Obraz z **tylnej** kamery wypełnia ekran i nie jest rozciągnięty.
- [ ] Ramki obiektów pokrywają się z obiektami (także przy szybkim obrocie telefonu).
- [ ] Kompas: obróć się do północy (sprawdź z aplikacją kompasu). Pasek pokazuje ~000°, a „E” jest po prawej.
- [ ] Pochylenie telefonu w górę/dół nie zmienia wskazania kompasu.
- [ ] Zapisz pinezkę, obróć się o 90° i wróć. Pinezka wraca w to samo miejsce obrazu.
- [ ] Gdy pinezka jest poza kadrem, przy krawędzi widać strzałkę we właściwą stronę.
- [ ] Szczypnięcie nad obiektem zapisuje go (bez fałszywych szczypnięć przy zaciskaniu pięści).
- [ ] Otwarta dłoń ~1,2 s przełącza mapę, a pięść ~1 s nad pinezką ją usuwa.
- [ ] „Monday” zapala bursztynową kropkę; „Monday, zapisz kubek” działa w jednym zdaniu.
- [ ] „Monday, gdzie jest kubek” odpowiada kierunkiem i odległością, a pinezka pulsuje.
- [ ] Monday nie reaguje na własny głos.
- [ ] Po zamknięciu i otwarciu strony pinezki i pokoje są na miejscu.
- [ ] Ekran nie gaśnie podczas używania.
- [ ] Licznik w prawym dolnym rogu (`obj … · dłoń …`): dłoń poniżej ~60 ms, obiekty poniżej ~400 ms.
      Jeśli działa na CPU, zanotuj to.
- [ ] Szacowane odległości (np. kubek z 1 m) są w rozsądnym zakresie. Jeśli nie, stroimy `FOV_LONG_DEG`.
