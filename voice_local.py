"""Install the Spanish models and run Vosk and Piper on the panel host."""

from hashlib import sha256
from importlib import invalidate_caches
from importlib.util import find_spec
from io import BytesIO
import json
from pathlib import Path, PurePosixPath
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Lock
from urllib.request import urlopen
import wave
from zipfile import ZipFile


VOSK_MODEL = "vosk-model-small-es-0.42"
PIPER_MODEL = "es_ES-davefx-medium.onnx"
PIPER_URL = ("https://huggingface.co/rhasspy/piper-voices/resolve/1f265c6bbb3612a8581fc384c91b23fe0b5a0297/"
             "es/es_ES/davefx/medium/")
FILES = {
    VOSK_MODEL + ".zip": (f"https://alphacephei.com/vosk/models/{VOSK_MODEL}.zip", 39817833,
                          "09b239888f633ef2f0b4e09736e3d9936acfd810bc65d53fad45261762c6511f"),
    PIPER_MODEL: (PIPER_URL + PIPER_MODEL, 63201294,
                  "6658b03b1a6c316ee4c265a9896abc1393353c2d9e1bca7d66c2c442e222a917"),
    PIPER_MODEL + ".json": (PIPER_URL + PIPER_MODEL + ".json", 4817,
                            "0e0dda87c732f6f38771ff274a6380d9252f327dca77aa2963d5fbdf9ec54842"),
}
PACKAGES = {"vosk": "vosk==0.3.45", "piper": "piper-tts==1.4.2"}


def download(name, target):
    url, length, checksum = FILES[name]
    digest, size = sha256(), 0
    with urlopen(url, timeout=30) as response, target.open("wb") as file:
        while chunk := response.read(1024 * 1024):
            size += len(chunk)
            if size > length:
                raise ValueError("El tamaño del modelo de voz no coincide.")
            digest.update(chunk)
            file.write(chunk)
    if size != length or digest.hexdigest() != checksum:
        raise ValueError("No se pudo verificar el modelo de voz descargado.")


class LocalVoice:
    def __init__(self, directory):
        self.directory = Path(directory) / ".voice-models"
        self.install_lock = Lock()
        self.recognizer_model = None
        self.speaker = None

    def has_vosk(self):
        model = self.directory / VOSK_MODEL
        return (model / "am" / "final.mdl").is_file() and (model / "conf" / "model.conf").is_file()

    def has_piper(self):
        return all((self.directory / name).is_file() for name in (PIPER_MODEL, PIPER_MODEL + ".json"))

    def ready(self):
        return self.has_vosk() and self.has_piper() and all(find_spec(module) is not None for module in PACKAGES)

    def install(self):
        if not self.install_lock.acquire(blocking=False):
            raise BlockingIOError("Ya se está preparando la voz local.")
        try:
            missing = [package for module, package in PACKAGES.items() if find_spec(module) is None]
            if missing:
                if sys.prefix == sys.base_prefix:
                    raise ValueError("Inicia Upic con un entorno virtual de Python para instalar Vosk y Piper.")
                subprocess.run([sys.executable, "-m", "pip", "install", "--only-binary", "vosk,piper-tts,onnxruntime",
                                "--prefer-binary", *missing], check=True, timeout=180, capture_output=True)
                invalidate_caches()
            self.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
            with TemporaryDirectory(dir=self.directory) as temp:
                staging = Path(temp)
                if not self.has_vosk():
                    name = VOSK_MODEL + ".zip"
                    download(name, staging / name)
                    with ZipFile(staging / name) as archive:
                        for item in archive.infolist():
                            parts = PurePosixPath(item.filename).parts
                            if not parts or parts[0] != VOSK_MODEL or ".." in parts or "\\" in item.filename:
                                raise ValueError("El archivo de Vosk tiene una estructura inesperada.")
                        archive.extractall(staging)
                    if (self.directory / VOSK_MODEL).exists():
                        raise ValueError("La carpeta de Vosk está incompleta. Revisa los modelos locales de Upic.")
                    (staging / VOSK_MODEL).replace(self.directory / VOSK_MODEL)
                if not self.has_piper():
                    for name in (PIPER_MODEL, PIPER_MODEL + ".json"):
                        download(name, staging / name)
                    for name in (PIPER_MODEL, PIPER_MODEL + ".json"):
                        (staging / name).replace(self.directory / name)
        finally:
            self.install_lock.release()

    def transcribe(self, audio):
        try:
            with wave.open(BytesIO(audio)) as wav:
                if (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) != (1, 2, 16000):
                    raise ValueError("La orden de voz debe estar en WAV mono a 16 kHz.")
                frames = wav.readframes(wav.getnframes())
        except (wave.Error, EOFError):
            raise ValueError("No se pudo leer el audio de la orden.") from None

        from vosk import KaldiRecognizer, Model, SetLogLevel

        if self.recognizer_model is None:
            SetLogLevel(-1)
            self.recognizer_model = Model(str(self.directory / VOSK_MODEL))
        recognizer = KaldiRecognizer(self.recognizer_model, 16000)
        parts = []
        for offset in range(0, len(frames), 8000):
            if recognizer.AcceptWaveform(frames[offset:offset + 8000]):
                parts.append(json.loads(recognizer.Result()).get("text", ""))
        parts.append(json.loads(recognizer.FinalResult()).get("text", ""))
        return " ".join(filter(None, parts)).strip()[:500]

    def synthesize(self, text):
        from piper import PiperVoice

        if self.speaker is None:
            self.speaker = PiperVoice.load(str(self.directory / PIPER_MODEL), use_cuda=False)
        buffer = BytesIO()
        with wave.open(buffer, "wb") as wav:
            self.speaker.synthesize_wav(text, wav)
        return buffer.getvalue()
