#!/usr/bin/env bash
# Składa katalog www/ dla aplikacji Android: strona + MediaPipe + modele w środku APK
# (dzięki temu modele działają bez internetu i nie pobierają się przy każdym starcie).
set -euo pipefail
cd "$(dirname "$0")/.."

CACHE=.cache/models
MODELS=https://storage.googleapis.com/mediapipe-models
mkdir -p "$CACHE"
fetch() { # fetch <plik w cache> <ścieżka na serwerze>
  if [ ! -s "$CACHE/$1" ]; then
    echo "pobieram $1"
    curl -fsSL --retry 3 -o "$CACHE/$1.tmp" "$MODELS/$2" && mv "$CACHE/$1.tmp" "$CACHE/$1"
  fi
}
fetch gesture_recognizer.task gesture_recognizer/gesture_recognizer/float16/latest/gesture_recognizer.task
fetch efficientdet_lite0.tflite object_detector/efficientdet_lite0/float16/latest/efficientdet_lite0.tflite
fetch mobilenet_v3_small.tflite image_embedder/mobilenet_v3_small/float32/latest/mobilenet_v3_small.tflite

MP=node_modules/@mediapipe/tasks-vision
[ -f "$MP/vision_bundle.mjs" ] || { echo "Brak $MP — uruchom: npm install"; exit 1; }

rm -rf www
mkdir -p www/mp/wasm www/mp/models
cp index.html app.js core.js www/
cp "$MP/vision_bundle.mjs" www/mp/
cp "$MP/wasm/vision_wasm_internal.js" "$MP/wasm/vision_wasm_internal.wasm" www/mp/wasm/
cp "$CACHE"/*.task "$CACHE"/*.tflite www/mp/models/
# mowa lokalna (Vosk): biblioteka + polski model
mkdir -p www/vendor www/models
cp node_modules/vosk-browser/dist/vosk.js www/vendor/
cp models/vosk-model-small-pl.tar.gz www/models/
du -sh www
