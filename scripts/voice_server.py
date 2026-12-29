"""Speaks text in the cloned voice, on this computer. Started by server/voice.ts.

POST /speak {"text": ..., "language": "en", "steps": 8} answers with 24 kHz 16-bit mono PCM.
Each language has its own sample of the voice: reference-en.wav with its words
in reference-en.txt, and so on. Listens on this computer only, and stops when the app that started it stops.
"""
import json
import os
import select
import socket
import sys
import threading
from collections import OrderedDict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

os.environ["HF_HUB_OFFLINE"] = "1"
import numpy as np
import torch
from omnivoice import OmniVoice

sys.path.insert(0, str(Path(__file__).resolve().parent))  # The built-in Python does not look here by itself.
import fast_voice

ENGINE = Path(sys.argv[2])


def go_first():
    """On Windows, gives the voice its own processor cores, ahead of the local AI that is still writing."""
    if sys.platform != "win32":
        return
    import ctypes
    kernel = ctypes.windll.kernel32
    kernel.GetCurrentProcess.restype = ctypes.c_void_p
    process = ctypes.c_void_p(kernel.GetCurrentProcess())
    kernel.SetPriorityClass(process, 0x8000)  # ABOVE_NORMAL
    if os.cpu_count() >= 40:  # Every second logical processor: one per physical core.
        kernel.SetProcessAffinityMask(process, ctypes.c_size_t(sum(1 << (2 * core) for core in range(16))))


class Cancelled(Exception):
    pass


class Voice:
    def __init__(self):
        torch.set_num_threads(min(16, max(1, (os.cpu_count() or 2) // 2)))
        OmniVoice._generate_iterative = fast_voice.generate_iterative
        self.model = OmniVoice.from_pretrained(str(ENGINE / "model"), device_map="cpu", dtype=torch.float32)
        self.prompts = {
            clip.stem.removeprefix("reference-"): self.model.create_voice_clone_prompt(
                ref_audio=str(clip), ref_text=clip.with_suffix(".txt").read_text("utf-8").strip())
            for clip in ENGINE.glob("reference-*.wav")
        }
        self.lock = threading.Lock()
        self.recent = OrderedDict()

    def speak(self, text, language, steps, cancelled):
        with self.lock:
            if text in self.recent:
                self.recent.move_to_end(text)
                return self.recent[text]

            def check():
                if cancelled():
                    raise Cancelled
            check()
            fast_voice.before_step = check
            with torch.inference_mode():
                audio = self.model.generate(
                    text=text, language=language, voice_clone_prompt=self.prompts[language], num_step=steps)[0]
            pcm = (np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes()
            self.recent[text] = pcm
            if len(self.recent) > 50:
                self.recent.popitem(last=False)
            return pcm


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        try:
            pcm = voice.speak(request["text"], request["language"], request["steps"], self.hung_up)
        except Cancelled:
            return
        self.send_response(200)
        self.send_header("Content-Length", str(len(pcm)))
        self.end_headers()
        self.wfile.write(pcm)

    def hung_up(self):
        """The app drops the connection when the caller interrupts."""
        readable, _, _ = select.select([self.connection], [], [], 0)
        try:
            return bool(readable) and not self.connection.recv(1, socket.MSG_PEEK)
        except OSError:
            return True

    def log_message(self, *_):
        pass


def stop_with_parent():
    sys.stdin.read()
    os._exit(0)


threading.Thread(target=stop_with_parent, daemon=True).start()
go_first()
voice = Voice()
server = ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler)
print("ready", flush=True)
server.serve_forever()
