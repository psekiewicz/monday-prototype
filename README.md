# Monday

Prototyp asystenta AR w przeglądarce telefonu. Kamera widzi obiekty, dłoń steruje
gestami, telefon wie, w którą stronę patrzysz, a głosem pytasz „Monday, gdzie są klucze?”.
Wszystko w jednej stronie, bez backendu, bez bundlera i bez kluczy API. Ta sama strona działa też
jako aplikacja Android (APK), z modelami w środku.

Interfejs udaje docelowe okulary AR: cienkie linie, małe etykiety, żadnych paneli.

## Pliki

| plik | co robi |
|---|---|
| `index.html` | wygląd: elementy HUD-u, style, ekran startowy |
| `core.js` | czyste funkcje (kąty, rzutowanie, gesty, komendy, pokoje). **Na górze są progi do strojenia.** |
| `app.js` | przeglądarka: kamera, czujniki, MediaPipe, rysowanie, dotyk, mowa |
| `test/core.test.mjs` | testy `core.js` w Node |
| `android/` | projekt aplikacji Android (Capacitor); `MondayNativePlugin.java` = mowa po polsku |
| `scripts/build-www.sh`, `scripts/build-apk.sh` | składanie aplikacji (strona + MediaPipe + modele → APK) |
| `.github/workflows/apk.yml` | GitHub Actions: buduje APK przy każdym wysłaniu zmian |

## Aplikacja Android (APK)

APK buduje się samo na GitHubie (Actions) po każdym `git push`. Gotowy plik leży w
**Releases → „Monday APK (najnowszy)” → `monday.apk`**:
`https://github.com/psekiewicz/monday-prototype/releases/tag/apk-latest`.

Instalacja na telefonie: otwórz ten link w Chrome na telefonie → pobierz `monday.apk` → otwórz →
zezwól Chrome na „instalowanie nieznanych aplikacji” → Zainstaluj. Kolejne wersje instalują się na starą
(ten sam klucz podpisu), dane zostają.

Czym aplikacja różni się od strony:

- **modele są w środku APK** (~35 MB): obraz działa bez internetu i nie pobiera się przy każdym starcie,
- model mowy Vosk też jest w środku (APK ok. 80 MB), więc po przełączeniu na mowę lokalną działa od razu i bez internetu,
- synteza (głos Monday) idzie przez Androida (TextToSpeech), a rozpoznawanie Google — przez systemowy
  SpeechRecognizer. Przy mowie Google Android gra „bip” przy każdym starcie słuchania; aplikacja na ten czas
  wycisza dźwięki **powiadomień i systemowe** i przywraca je, gdy zamkniesz/zminimalizujesz Monday
  (przy mowie lokalnej nic nie wycisza),
- ekran nie gaśnie, obraz jest tylko pionowy,
- podgląd konsoli (wpisy `[mowa]`, `[ślad]`): telefon kablem do komputera, w Chrome `chrome://inspect`.

Lokalnie (Node 22, Java 21, Android SDK z platformą 36): `npm ci && npm run apk` → `dist/monday.apk`.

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
| ✌ dwa palce, ~0,8 s | przełącza dużą mapę |
| 👎 kciuk w dół nad pinezką (albo przy otwartej karcie), ~1 s | usuwa pinezkę (czerwony pierścień) |
| 👍 kciuk w górę, ~0,7 s | „tak” — potwierdza reset |

Pozy rozpoznaje sieć neuronowa (MediaPipe GestureRecognizer), a nie liczenie palców.
**Gest liczy się tylko wtedy, gdy go zrobisz**: dłoń musi być już w kadrze w innej pozie i dopiero wtedy
przejść w ✌/👎/👍. Dłoń, która po prostu leży w kadrze albo wjeżdża do niego już ułożona, nic nie robi
(pod kursorem pojawi się wtedy „opuść i powtórz gest”). Otwarta dłoń i pięść nie mają żadnej akcji.

Kursor to punkt między czubkiem kciuka a wskazującego. Bez dłoni kursorem jest celownik na środku ekranu.

**Obiekty i osoby** są śledzone: każdy prawdziwy obiekt to jeden „ślad” z numerem (osoba 1, osoba 2…),
także gdy detektor raz go nie zobaczy albo gdy obrócisz telefon i wrócisz. Do tego sieć MobileNet liczy
„odcisk wyglądu” każdego obiektu, więc osoba, która wyszła z kadru i wróciła, dostaje ten sam numer,
a zapamiętana osoba („Monday, to jest Ania”) jest rozpoznawana z imienia. Rozpoznawanie jest po
**wyglądzie całej sylwetki (ubranie, kolory)**, nie po twarzy: po przebraniu się Ania będzie „nową” osobą,
a dwie osoby w bardzo podobnych ubraniach mogą się pomylić.

**Dotyk** (do testów bez dłoni): dotknięcie obiektu go przypina, dotknięcie pinezki pokazuje szczegóły,
dotknięcie małej mapy ją powiększa, a dotknięcie dużej mapy ją zamyka.

**Rozpoznawanie mowy — dwa silniki** (strona i aplikacja tak samo):

| | lokalne | Google (domyślne) |
|---|---|---|
| co to | [Vosk](https://alphacephei.com/vosk/), polski model `vosk-model-small-pl` w WebAssembly | Web Speech API / Android SpeechRecognizer |
| gdzie liczy | w telefonie | na serwerach Google (chyba że jest pakiet offline) |
| internet | nie (strona pobiera model ~53 MB raz i trzyma go w pamięci przeglądarki) | tak |
| jakość | słabsza, zwłaszcza imiona i nazwy | lepsza |
| pamięć | ~150–250 MB więcej | — |

Przełączanie: **dotknij kropki mikrofonu** (prawy górny róg) albo powiedz „Monday, mowa Google” /
„Monday, mowa lokalna”. Wybór jest zapamiętywany. Domyślnie działa Google; lokalne włącza się dopiero po przełączeniu (wtedy strona pobiera model). Gdy lokalne się nie uruchomi, Monday wraca na Google.
Model lokalny słyszy angielskie „Monday” różnie („madej”, „mondey”), dlatego słowo wybudzające jest
dopasowywane z tolerancją 1 litery (`isWakeWord` w `core.js`).

**Głos:** najpierw „Monday” (działa też „Jarvis”). Samo słowo uzbraja nasłuch na 7 s (kropka robi się bursztynowa),
ale komenda może paść w tym samym zdaniu.

| komenda | przykład |
|---|---|
| zapisz [nazwa] | „Monday, zapisz kubek Ani” |
| nazwij [nazwa] | „Monday, nazwij Mruczek” (ostatnia/wybrana pinezka) |
| notatka [tekst] | „Monday, notatka podlać we wtorek” |
| co to | „Monday, co to jest?” (bez niczego pod celownikiem: „Widzę: Ania, osoba 2 i kubek.”) |
| to jest [imię] | „Monday, to jest Ania” — zapamiętuje wygląd osoby pod celownikiem (powtórz z innej strony = lepiej) |
| kto to | „Monday, kto to?” → „To Ania.” |
| zapomnij [imię] | „Monday, zapomnij Anię” |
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
- `TRACK`: śledzenie i rozpoznawanie. `REID_SIM` / `PERSON_SIM` to progi podobieństwa wyglądu
  (0..1). Gdy Monday myli osoby — podnieś; gdy nie poznaje tej samej osoby — obniż,
- `WAKE_WORDS`: warianty „Monday”. Jeśli telefon słyszy je inaczej, podłącz go do komputera, otwórz
  `chrome://inspect` i zobacz w konsoli wpisy `[mowa]`, a potem dopisz brakujący wariant.

## Ważne ograniczenia

- **Mapa jest przybliżona.** Zakładamy, że stoisz w jednym miejscu. Pinezka to kierunek plus szacowana odległość.
  Pozycji nie śledzimy, więc po przejściu przez pokój pinezki „jadą” razem z tobą.
- **Odległość** liczymy z rozmiaru ramki i typowego rozmiaru klasy. Kubek zasłonięty w połowie wyjdzie dalej, niż jest.
- **Rozpoznawanie mowy** domyślnie idzie przez Google (dźwięk trafia do Google). Tryb lokalny (Vosk) działa w telefonie.
  Modele obrazu na stronie ściągają się z CDN, ale działają lokalnie w telefonie (w APK są w środku).
- **Telefon w pionie.** Rzutowanie pinezek nie uwzględnia obrotu wokół osi patrzenia (przechylenia na bok),
  więc przy telefonie trzymanym krzywo pinezki lekko się rozjadą.
- Detekcja działa w głównym wątku. Na słabym telefonie może to dawać krótkie przycięcia przy każdej detekcji obiektów.

## Co zostało sprawdzone

Sprawdzone automatycznie (w tym repozytorium):

- `node --check` dla `core.js` i `app.js`; 66 testów `core.js` przechodzi (m.in. śledzenie obiektów, ponowne
  rozpoznanie osoby, gesty z siecią: nieruchoma dłoń nic nie robi): kąty, kompensacja pochylenia,
  rzutowanie i jego odwrotność, `object-fit: cover`, odległość, gesty z histerezą, przytrzymania,
  parsowanie komend, odmiana nazw, pokoje, wczytywanie z pamięci,
- strona w headless Chromium z fałszywą kamerą (zdjęcie kota, psa i dłoni):
  - modele wczytują się z CDN (delegat GPU),
  - detekcja znajduje psa, kota i osobę, a landmarki dłoni działają,
  - dotknięcie przypina obiekt dokładnie w miejscu dotknięcia,
  - komendy głosowe (przez `monday.say`) i zmiana pokoju działają, a stan przetrwał przeładowanie,
  - po obrocie (sztuczne `deviceorientationabsolute`) pinezka zamienia się w strzałkę przy krawędzi,
- łańcuch gestów z podstawionymi wynikami sieci: otwarta dłoń leżąca 5 s nic nie robi, dłoń wjeżdżająca jako ✌
  nic nie robi, świadome ✌ otwiera/zamyka mapę raz, szczypnięcie zapisuje, 👎 nad pinezką usuwa,
- śledzenie na zdjęciu z 3 osobami: przez 5 s te same 4 numery (3 osoby + krawat); po „wyjściu” wszystkich
  wracają z tymi samymi numerami, a „Monday, to jest Ania” → „kto to” → „To Ania.” działa także po powrocie.
  Wygląd różnych osób: podobieństwo 0,03–0,2 (próg 0,68–0,72).

- mowa lokalna (Vosk) w Chromium z dźwiękiem z pliku (głos syntezatora espeak): „Mandej, co to jest / lista /
  pokaż mapę / pomoc” → rozpoznane jako „madej …” i wykonane; model z pamięci podręcznej przy drugim starcie;
  przełączanie silników komendą i kropką mikrofonu.

**Nie** sprawdzone: jakość Vosk z prawdziwym głosem i hałasem (syntezator to tylko przybliżenie), samo APK na telefonie (buduje je GitHub Actions; wtyczka mowy, uprawnienia, wyciszanie „bip”
są napisane, ale nie uruchomione na urządzeniu), rozpoznawanie tej samej osoby w ruchu i przy innym świetle
(progi trzeba będzie stroić). Wymaga telefonu też: prawdziwy kompas i jego kierunek, uprawnienia na Androidzie/iOS,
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
- [ ] Dłoń leżąca w kadrze nic nie robi; ✌ (zrobione w kadrze) ~0,8 s przełącza mapę; 👎 nad pinezką ją usuwa.
- [ ] Jedna osoba = jedna ramka z jednym numerem, także gdy chodzi; po wyjściu i powrocie ten sam numer.
- [ ] „Monday, to jest …” a potem „kto to” zwraca imię; po odwróceniu się i powrocie nadal.
- [ ] APK: instaluje się, pyta o aparat i mikrofon, modele ładują się bez internetu, „Monday, pomoc” działa.
- [ ] „Monday” zapala bursztynową kropkę; „Monday, zapisz kubek” działa w jednym zdaniu.
- [ ] „Monday, gdzie jest kubek” odpowiada kierunkiem i odległością, a pinezka pulsuje.
- [ ] Monday nie reaguje na własny głos.
- [ ] Po zamknięciu i otwarciu strony pinezki i pokoje są na miejscu.
- [ ] Ekran nie gaśnie podczas używania.
- [ ] Licznik w prawym dolnym rogu (`obj … · dłoń …`): dłoń poniżej ~60 ms, obiekty poniżej ~400 ms.
      Jeśli działa na CPU, zanotuj to.
- [ ] Szacowane odległości (np. kubek z 1 m) są w rozsądnym zakresie. Jeśli nie, stroimy `FOV_LONG_DEG`.
