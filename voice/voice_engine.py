import sys
import os
from pathlib import Path

nv = Path(sys.executable).parent.parent / "Lib" / "site-packages" / "nvidia"
dll_dirs = [str(p) for p in nv.glob("*/bin") if p.is_dir()]
os.environ["PATH"] = os.pathsep.join(dll_dirs + [os.environ["PATH"]])
dll_handles = [os.add_dll_directory(p) for p in dll_dirs]

import json
import base64
import time
import numpy as np
import torch
import torchaudio

from faster_whisper import WhisperModel
from voice_text import normalize_tts

try:
    from piper import PiperVoice
except Exception:
    PiperVoice = None

torch.set_num_threads(4)

try:
    whisper = WhisperModel(
        "turbo",
        device="cuda",
        compute_type="int8_float16"
    )
except Exception as e:
    print(f"[Voice] Whisper CUDA failed, using CPU fallback: {e}", file=sys.stderr, flush=True)
    whisper = WhisperModel(
        "turbo",
        device="cpu",
        compute_type="int8"
    )

PIPER_MODEL_PATH = Path(__file__).parent / "models" / "ru_RU-denis-medium.onnx"
piper_voice = None
if PiperVoice is not None and PIPER_MODEL_PATH.exists():
    try:
        piper_voice = PiperVoice.load(str(PIPER_MODEL_PATH))
    except Exception as e:
        print(f"[Voice] Piper load failed, using Silero fallback: {e}", file=sys.stderr, flush=True)

tts, _ = torch.hub.load(
    repo_or_dir="snakers4/silero-models",
    model="silero_tts",
    language="ru",
    speaker="v4_ru",
    trust_repo=True
)

tts.to(torch.device("cpu"))


def synthesize_pcm_48k(raw_text: str) -> np.ndarray:
    text = normalize_tts(raw_text)
    if piper_voice is not None:
        try:
            chunks = [c.audio_int16_array for c in piper_voice.synthesize(text)]
            if chunks:
                pcm_src = np.concatenate(chunks).astype(np.float32) / 32768.0
                if piper_voice.config.sample_rate != 48000:
                    pcm_48 = torchaudio.functional.resample(
                        torch.from_numpy(pcm_src),
                        piper_voice.config.sample_rate,
                        48000
                    ).numpy()
                else:
                    pcm_48 = pcm_src
                return (np.clip(pcm_48, -1.0, 1.0) * 32767).astype("<i2")
        except Exception as e:
            print(f"[Voice] Piper synth fallback to Silero: {e}", file=sys.stderr, flush=True)

    audio = tts.apply_tts(
        text=text,
        speaker="eugene",
        sample_rate=48000
    )
    return (np.clip(audio.numpy(), -1, 1) * 32767).astype("<i2")

def send(data):
    print(json.dumps(data, ensure_ascii=False), flush=True)

send({"event": "ready"})

for line in sys.stdin:
    req = {}
    try:
        req = json.loads(line)
        start = time.perf_counter()

        if req["type"] == "stt":
            raw = base64.b64decode(req["audio"])
            pcm = np.frombuffer(raw, dtype="<i2")
            audio = pcm.astype(np.float32) / 32768.0
            audio = torchaudio.functional.resample(torch.from_numpy(audio), 48000, 16000).numpy()

            if np.sqrt(np.mean(audio ** 2)) < 0.001:
                send({"id": req.get("id"), "event": "transcription", "text": "", "seconds": 0})
                continue

            segments, _ = whisper.transcribe(
                audio,
                language="ru",
                beam_size=5,
                vad_filter=True,
                condition_on_previous_text=False,
                temperature=0.0,
                initial_prompt="Разговор друзей в Майнкрафте. Усатый Художник, Спидиди, Пидиди, гравий, берёза, незерит, кирка, остров, сундук. Разговорная русская речь, игровой сленг и ненормативная лексика."
            )

            text = " ".join(
                s.text.strip() for s in segments
            ).strip()

            send({
                "id": req.get("id"),
                "event": "transcription",
                "text": text,
                "seconds": round(time.perf_counter()-start, 3)
            })

        elif req["type"] == "tts":
            pcm = synthesize_pcm_48k(req["text"])

            send({
                "id": req.get("id"),
                "event": "speech",
                "audio": base64.b64encode(
                    pcm.tobytes()
                ).decode("ascii"),
                "seconds": round(time.perf_counter()-start, 3)
            })

    except Exception as e:
        send({"id": req.get("id") if isinstance(req, dict) else None, "event": "error", "message": str(e)})
