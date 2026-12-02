package io.github.psekiewicz.monday;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.AudioManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.Locale;

/**
 * Mowa dla Monday w aplikacji Android.
 *
 * WebView (silnik strony w aplikacji) nie ma rozpoznawania mowy z przeglądarki,
 * więc robimy to tutaj, systemowym SpeechRecognizer:
 *  - słuchamy w kółko: po każdym wyniku albo ciszy startujemy od nowa,
 *  - wynik (do 3 wersji tekstu) idzie do strony zdarzeniem "speech",
 *  - na czas mówienia (TextToSpeech) nie słuchamy, żeby Monday nie słyszał sam siebie.
 *
 * Zdarzenia dla strony: speech {texts}, speechError {error}, ttsDone {}.
 */
@CapacitorPlugin(name = "MondayNative")
public class MondayNativePlugin extends Plugin implements RecognitionListener {

    private final Handler main = new Handler(Looper.getMainLooper());

    private SpeechRecognizer recognizer;
    private String lang = "pl-PL";
    private boolean wanted = false;     // strona chce słuchać
    private boolean listening = false;  // rozpoznawanie właśnie trwa
    private boolean paused = false;     // aplikacja w tle
    private boolean speaking = false;   // Monday mówi
    private int restartDelay = 250;

    // Dźwięk "bip" przy każdym starcie rozpoznawania: wyciszamy strumienie powiadomień/systemu,
    // dopóki słuchamy. Przywracamy przy pauzie, zatrzymaniu i zamknięciu.
    private boolean muteBeep = true;
    private boolean muted = false;

    private TextToSpeech tts;
    private boolean ttsReady = false;
    private String pendingText = null;
    private float pendingRate = 1f;
    private int utterance = 0;

    @Override
    public void load() {
        unmute(); // na wypadek, gdyby poprzednie uruchomienie skończyło się awarią
        tts = new TextToSpeech(getContext(), (status) -> {
            ttsReady = status == TextToSpeech.SUCCESS;
            if (ttsReady) {
                tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override public void onStart(String id) {}
                    @Override public void onDone(String id) { main.post(() -> afterSpeech()); }
                    @Override public void onError(String id) { main.post(() -> afterSpeech()); }
                });
                if (pendingText != null) { speakNow(pendingText, pendingRate); pendingText = null; }
            }
        });
    }

    // ------------------------------------------------------------------ metody dla strony

    @PluginMethod
    public void startListening(PluginCall call) {
        lang = call.getString("lang", "pl-PL");
        muteBeep = call.getBoolean("muteBeep", true);
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            call.reject("not-allowed");
            return;
        }
        if (!SpeechRecognizer.isRecognitionAvailable(getContext())) {
            call.reject("unavailable");
            return;
        }
        wanted = true;
        main.post(this::startNow);
        call.resolve();
    }

    @PluginMethod
    public void stopListening(PluginCall call) {
        wanted = false;
        main.post(() -> { stopNow(); unmute(); });
        call.resolve();
    }

    @PluginMethod
    public void speak(PluginCall call) {
        String text = call.getString("text", "");
        lang = call.getString("lang", lang);
        float rate = call.getFloat("rate", 1f);
        main.post(() -> {
            speaking = true;
            stopNow(); // nie słuchamy samych siebie
            if (ttsReady) speakNow(text, rate);
            else { pendingText = text; pendingRate = rate; }
        });
        call.resolve();
    }

    @PluginMethod
    public void stopSpeaking(PluginCall call) {
        main.post(() -> { if (tts != null) tts.stop(); afterSpeech(); });
        call.resolve();
    }

    // ------------------------------------------------------------------ cykl życia aplikacji

    @Override
    protected void handleOnPause() {
        paused = true;
        main.post(() -> { stopNow(); unmute(); if (tts != null) tts.stop(); speaking = false; });
    }

    @Override
    protected void handleOnResume() {
        paused = false;
        scheduleRestart(300);
    }

    @Override
    protected void handleOnDestroy() {
        wanted = false;
        main.post(() -> {
            if (recognizer != null) { recognizer.destroy(); recognizer = null; }
            if (tts != null) { tts.shutdown(); tts = null; }
            unmute();
        });
    }

    // ------------------------------------------------------------------ rozpoznawanie

    private void startNow() {
        if (!wanted || paused || speaking || listening) return;
        try {
            if (recognizer == null) {
                recognizer = SpeechRecognizer.createSpeechRecognizer(getContext());
                recognizer.setRecognitionListener(this);
            }
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, lang);
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3);
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false);
            intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getContext().getPackageName());
            mute();
            listening = true;
            recognizer.startListening(intent);
        } catch (Exception e) {
            listening = false;
            restartDelay = Math.min(5000, restartDelay * 2);
            scheduleRestart(restartDelay);
        }
    }

    private void stopNow() {
        listening = false;
        main.removeCallbacks(restartRunnable);
        if (recognizer != null) {
            try { recognizer.cancel(); } catch (Exception ignored) {}
        }
    }

    private final Runnable restartRunnable = this::startNow;

    private void scheduleRestart(int delay) {
        main.removeCallbacks(restartRunnable);
        main.postDelayed(restartRunnable, delay);
    }

    private void afterSpeech() {
        speaking = false;
        notifyListeners("ttsDone", new JSObject());
        scheduleRestart(350); // chwila ciszy, żeby nie złapać końcówki własnego głosu
    }

    @Override
    public void onResults(Bundle results) {
        listening = false;
        restartDelay = 250;
        ArrayList<String> texts = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        if (texts != null && !texts.isEmpty()) {
            JSObject ev = new JSObject();
            ev.put("texts", new JSArray(texts));
            notifyListeners("speech", ev);
        }
        scheduleRestart(100);
    }

    @Override
    public void onError(int error) {
        listening = false;
        String name = null;
        int delay = 250;
        switch (error) {
            case SpeechRecognizer.ERROR_NO_MATCH:
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
                restartDelay = 250; // zwykła cisza
                break;
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
                wanted = false;
                name = "not-allowed";
                break;
            case SpeechRecognizer.ERROR_NETWORK:
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
            case SpeechRecognizer.ERROR_SERVER:
                name = "network";
                restartDelay = Math.min(8000, restartDelay * 2);
                delay = restartDelay;
                break;
            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY:
                // Usługa się zawiesiła — tworzymy ją od nowa.
                if (recognizer != null) { recognizer.destroy(); recognizer = null; }
                delay = 600;
                break;
            case 12: // ERROR_LANGUAGE_NOT_SUPPORTED (Android 12+)
            case 13: // ERROR_LANGUAGE_UNAVAILABLE
                name = "language";
                restartDelay = Math.min(30000, restartDelay * 4);
                delay = restartDelay;
                break;
            default:
                restartDelay = Math.min(5000, restartDelay * 2);
                delay = restartDelay;
        }
        if (name != null) {
            JSObject ev = new JSObject();
            ev.put("error", name);
            ev.put("code", error);
            notifyListeners("speechError", ev);
        }
        if (wanted) scheduleRestart(delay);
        else unmute();
    }

    @Override public void onReadyForSpeech(Bundle params) {}
    @Override public void onBeginningOfSpeech() {}
    @Override public void onRmsChanged(float rmsdB) {}
    @Override public void onBufferReceived(byte[] buffer) {}
    @Override public void onEndOfSpeech() {}
    @Override public void onPartialResults(Bundle partialResults) {}
    @Override public void onEvent(int eventType, Bundle params) {}

    // ------------------------------------------------------------------ mówienie

    private void speakNow(String text, float rate) {
        try {
            Locale loc = Locale.forLanguageTag(lang);
            if (tts.isLanguageAvailable(loc) >= TextToSpeech.LANG_AVAILABLE) tts.setLanguage(loc);
            tts.setSpeechRate(rate);
            tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "m" + (utterance++));
        } catch (Exception e) {
            afterSpeech();
        }
    }

    // ------------------------------------------------------------------ wyciszanie "bip"

    // Zapisujemy w pamięci aplikacji, że to MY wyciszyliśmy — po awarii przywracamy tylko wtedy
    // (nie ruszamy wyciszenia, które ustawił sam użytkownik).
    private static final String PREFS = "monday", KEY_MUTED = "mutedByMonday";

    private void mute() {
        if (!muteBeep || muted) return;
        setMuted(true);
        muted = true;
        getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_MUTED, true).apply();
    }

    private void unmute() {
        boolean flagged = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_MUTED, false);
        if (!muted && !flagged) return;
        setMuted(false);
        muted = false;
        getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_MUTED, false).apply();
    }

    private void setMuted(boolean on) {
        AudioManager am = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        if (am == null) return;
        int dir = on ? AudioManager.ADJUST_MUTE : AudioManager.ADJUST_UNMUTE;
        for (int stream : new int[] { AudioManager.STREAM_NOTIFICATION, AudioManager.STREAM_SYSTEM }) {
            try {
                am.adjustStreamVolume(stream, dir, 0);
            } catch (Exception ignored) {
                // Tryb "Nie przeszkadzać" może zabronić zmian — wtedy po prostu będzie "bip".
            }
        }
    }
}
