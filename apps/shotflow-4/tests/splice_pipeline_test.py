"""Offline media checks. Uses temporary synth clips and no project data."""
import importlib.util
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("audit", ROOT / "rendered-splice-audit.py")
audit = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(audit)


def ff(*args):
    return audit.command("ffmpeg", "-nostdin", "-y", "-v", "error", *map(str, args))


class ExportChecks(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="audit-videos-")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.ref = self.root / "base.mp4"
        self.actor = self.root / "creator.mp4"
        self.out = self.root / "out.mp4"
        for file, hz in [(self.ref, 256), (self.actor, 812)]:
            ff("-f", "lavfi", "-i", "testsrc2=s=360x640:d=2:r=30", "-f", "lavfi", "-i",
               f"sine=duration=2:frequency={hz}", "-c:v", "libx264", "-c:a", "aac", file)

    def test_reference_pixel_cache_and_burned_overlay(self):
        cue = dict(text="MASK", start=0, end=2, style=dict(x=.5, y=.75, size=.09, outline=.08,
                                                          fontFamily="Arial", fontWeight=700))
        script = subprocess.check_output([
            "node", "-e", "process.stdout.write(require('./original-production').styledAss([JSON.parse(process.argv[1])],360,640))",
            json.dumps(cue)], cwd=ROOT, text=True)
        ass = self.root / "burn.ass"
        ass.write_text(script, encoding="utf8")
        ff("-i", self.ref, "-vf", f"fps=30,ass=filename='{ass}'", "-c:a", "copy", self.out)
        record = self.root / "m.json"
        record.write_text(json.dumps(dict(originalAudio=True, visualChange={},
            timeline=[dict(start=0, end=2, sourceId="b", sourceStart=0, subtitles=[cue])])))
        task = dict(output=str(self.out), manifest=str(record), fontsDir=str(self.root),
                    subtitleScripts={"0": script}, auditCache=str(self.root / "cache"))
        def read():
            return audit.audit(task, str(self.ref), [{"id": "b", "path": str(self.ref)}])
        self.assertFalse(read()["suspect_frames"])
        self.assertEqual(read()["reference_reuse"], 1)
        task["output"] = str(self.ref)
        self.assertTrue(read()["suspect_frames"])

    def test_switched_audio_excludes_the_other_speaker(self):
        parts = []
        for i, (f, start, dur) in enumerate([(self.ref, 0, .5), (self.actor, 0, 1), (self.ref, 1.5, .5)]):
            wav = self.root / f"{i}.wav"
            n = round(dur * 48000)
            ff("-ss", start, "-i", f, "-map", "0:a:0", "-af",
               f"aresample=48000:async=1:first_pts=0,apad=whole_len={n},atrim=end_sample={n}",
               "-ar", 48000, "-ac", 2, "-c:a", "pcm_s16le", wav)
            parts.append(f"file '{wav}'\n")
        listing = self.root / "audio.txt"
        listing.write_text("".join(parts))
        track = self.root / "track.m4a"
        ff("-f", "concat", "-safe", "0", "-i", listing, "-c:a", "aac", "-b:a", "192k", track)
        ff("-i", self.ref, "-i", track, "-map", "0:v:0", "-map", "1:a:0", "-c", "copy", self.out)
        m = dict(audioMode="exclusive-creator-source", originalAudio=False,
                 switchedAudioHash=audit.audio_hash(track).decode().strip(),
                 timeline=[dict(start=0, end=.5), dict(start=.5, end=1.5, sourceStart=0,
                 sourceId="guest", audioSource="creator"), dict(start=1.5, end=2)])
        self.assertEqual(audit.verify_switched_audio(m, self.out, self.ref, {"guest": self.actor}, track), (True, 1))
        with self.assertRaises(ValueError):
            audit.verify_switched_audio(m, self.out, self.ref, {"guest": self.ref}, track)


if __name__ == "__main__":
    unittest.main()
