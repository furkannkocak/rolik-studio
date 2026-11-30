#!/usr/bin/env python3
"""Word-level transcription runner for Rolik Studio.

Usage: python3 scripts/transcribe.py <media-file> [model] [language]
Prints JSON: {"engine": "...", "language": "...", "words": [{"w": "...", "s": 0.00, "e": 0.00}, ...]}

Tries faster-whisper first (fast, CPU/Metal friendly), then openai-whisper.
Install one of them:  pip3 install faster-whisper   (recommended)
"""
import json
import sys


def r2(x):
    return round(float(x), 2)


def with_faster_whisper(path, model_name, language):
    from faster_whisper import WhisperModel  # noqa
    model = WhisperModel(model_name, device="auto", compute_type="auto")
    segments, info = model.transcribe(path, word_timestamps=True, language=language, vad_filter=True)
    words = []
    for seg in segments:
        for w in seg.words or []:
            text = w.word.strip()
            if text:
                words.append({"w": text, "s": r2(w.start), "e": r2(w.end)})
    return {"engine": f"faster-whisper/{model_name}", "language": info.language, "words": words}


def with_openai_whisper(path, model_name, language):
    import whisper  # noqa
    model = whisper.load_model(model_name)
    res = model.transcribe(path, word_timestamps=True, language=language)
    words = []
    for seg in res.get("segments", []):
        for w in seg.get("words", []):
            text = w["word"].strip()
            if text:
                words.append({"w": text, "s": r2(w["start"]), "e": r2(w["end"])})
    return {"engine": f"openai-whisper/{model_name}", "language": res.get("language"), "words": words}


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "usage: transcribe.py <file> [model] [language]"}))
        sys.exit(2)
    path = sys.argv[1]
    model_name = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] else "small"
    language = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] else None
    errors = []
    for fn in (with_faster_whisper, with_openai_whisper):
        try:
            out = fn(path, model_name, language)
            print(json.dumps(out))
            return
        except ImportError as e:
            errors.append(f"{fn.__name__}: not installed ({e})")
        except Exception as e:  # noqa
            errors.append(f"{fn.__name__}: {e}")
    print(json.dumps({"error": "; ".join(errors), "missing": True}))
    sys.exit(3)


if __name__ == "__main__":
    main()
