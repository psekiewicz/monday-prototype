#!/usr/bin/env bash
# Buduje aplikację Android: dist/monday.apk
# Wymaga: Node 18+, Java 21, Android SDK (ANDROID_HOME). Szczegóły w README.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -d node_modules/@capacitor/android ] || npm ci
./scripts/build-www.sh
npx cap sync android
(cd android && ./gradlew --no-daemon assembleDebug)
mkdir -p dist
cp android/app/build/outputs/apk/debug/app-debug.apk dist/monday.apk
ls -lh dist/monday.apk
