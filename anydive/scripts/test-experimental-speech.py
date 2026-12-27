"""Protocol smoke tests with fake inference, real pipes/resampling/credits.
No checkpoints, microphone, credentials, network or user recordings are used.
"""
import base64
import json
import os
from pathlib import Path
import select
import subprocess
import sys
import tempfile
import unittest

WORKER = Path(__file__).resolve().parents[1] / 'app' / 'speech-worker.py'
INSTALLER = WORKER.with_name('speech-install.py')


class WorkerTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        (self.root / 'torch.py').write_text('class Tensor: pass\ndef set_num_threads(n): assert n == 2\n')
        (self.root / 'model').mkdir()
        (self.root / 'voice.wav').write_bytes(b'fixture')
        self.settings = dict(asrModel=str(self.root / 'model'), ttsModel=str(self.root / 'model'),
                             cosyRepo=str(self.root), promptWav=str(self.root / 'voice.wav'),
                             promptText='测试音色', voiceConsent=True)
        self.child = None
        self.progress = []

    def tearDown(self):
        if self.child:
            self.child.terminate()
            self.child.communicate(timeout=3)
        self.directory.cleanup()

    def start(self, mode, diagnostics=False):
        env = {**os.environ, 'PYTHONPATH': str(self.root)}
        self.child = subprocess.Popen([sys.executable, '-u', str(WORKER), mode], stdin=subprocess.PIPE,
                                      stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, bufsize=0)
        self.send(dict(op='init', settings=self.settings, diagnostics=diagnostics))
        self.assertEqual(self.read()['type'], 'ready')

    def send(self, value):
        self.child.stdin.write((json.dumps(value) + '\n').encode())
        self.child.stdin.flush()

    def read(self, timeout=5):
        import time
        deadline = time.monotonic() + timeout
        while True:
            row = self.read_raw(max(0, deadline - time.monotonic()))
            if row['type'] != 'progress':
                return row
            self.progress.append(row)

    def read_raw(self, timeout=5):
        if not select.select([self.child.stdout], [], [], timeout)[0]:
            self.fail('worker response timed out')
        return json.loads(self.child.stdout.readline())

    def progress_until(self, phase, state):
        import time
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            row = self.read_raw(max(0, deadline - time.monotonic()))
            self.assertEqual(row['type'], 'progress')
            self.progress.append(row)
            if (row['phase'], row['state']) == (phase, state):
                return row
        self.fail('progress not received')

    def test_asr_pcm_partial_final_and_retired_generation(self):
        (self.root / 'funasr.py').write_text('''
import socket
class AutoModel:
 def __init__(self, **kw):
  assert kw['device'] == 'cpu' and kw['disable_update']
 def generate(self, input, cache, is_final, **kw):
  assert len(input) in (320,9600)
  print('library progress must stay off the protocol pipe')
  s=socket.socket()
  try:
   s.connect(('127.0.0.1', 9))
   raise AssertionError('network was permitted')
  except OSError: pass
  finally: s.close()
  return [{'text':'好' if is_final else '你'}]
''')
        self.start('asr')
        self.send(dict(op='begin', id=1, generation=0))
        pcm = base64.b64encode(bytes(960)).decode()
        for i in range(30):
            self.send(dict(op='audio', id=1, generation=0, sequence=i + 1, pcm=pcm))
        rows = [self.read() for _ in range(31)]
        self.assertEqual(sum(r['type'] == 'accepted' for r in rows), 30)
        self.assertEqual(rows[-1]['text'], '你')
        self.send(dict(op='end', id=1, generation=0))
        self.assertEqual(self.read()['text'], '你好')
        self.send(dict(op='cancel', generation=1))
        self.send(dict(op='audio', id=1, generation=0, sequence=31, pcm=pcm))
        self.send(dict(op='begin', id=2, generation=1))
        self.send(dict(op='end', id=2, generation=1))
        row = self.read()
        self.assertEqual((row['id'], row['generation'], row['text']), (2, 1, '好'))

    def qwen_fake(self, blocking=False):
        self.settings['asr'] = 'qwen3-asr'
        # The MLX path must not import the old CPU Torch dependency at all.
        (self.root / 'torch.py').write_text('raise ImportError("Torch must not be used by Qwen MLX")')
        (self.root / 'mlx_qwen3_asr.py').write_text('''
import socket, time
from pathlib import Path
from types import SimpleNamespace
class Session:
 def __init__(self, model):
  self.root=Path(model).parent
  self.count=0
  s=socket.socket()
  try:
   s.connect_ex(('127.0.0.1',9))
   raise AssertionError('Qwen inference was allowed online')
  except OSError: pass
  finally: s.close()
 def init_streaming(self, **kw):
  assert kw['language'] is None and kw['sample_rate']==16000
  assert kw['chunk_size_sec']==0.8 and kw['max_context_sec']==15
  assert kw['reuse_window_prefix'] and kw['max_new_tokens']==512
  self.count+=1
  return SimpleNamespace(text='', feeds=0, id=self.count)
 def feed_audio(self, pcm, state):
  assert len(pcm)==12800, len(pcm)
  assert str(pcm.dtype)=='float32'
  state.feeds+=1
  state.text='写 anydad' if state.feeds==1 else '写 AnyDive'
  if state.id==2 and (self.root/'block').exists():
   (self.root/'decoding').touch()
   deadline=time.monotonic()+4
   while not (self.root/'release').exists() and time.monotonic()<deadline: time.sleep(0.01)
 def finish_streaming(self, state):
  state.text='写 AnyDive 在右边'
''')
        if blocking:
            (self.root / 'block').touch()

    def feed_qwen_chunk(self, id, generation=0, first=1):
        pcm = base64.b64encode(bytes(960)).decode()
        # Consume each credit like the actual Node adapter, no unlimited pipe.
        for i in range(40):
            self.send(dict(op='audio', id=id, generation=generation, sequence=first+i, pcm=pcm))
            self.assertEqual(self.read()['type'], 'accepted')

    def test_qwen_cumulative_revision_final_and_empty_turn_without_torch(self):
        self.qwen_fake()
        self.start('asr')
        self.send(dict(op='begin', id=1, generation=0))
        self.feed_qwen_chunk(1)
        self.assertEqual(self.read()['text'], '写 anydad')
        self.feed_qwen_chunk(1, first=41)
        self.assertEqual(self.read()['text'], '写 AnyDive', 'revised text must replace, not append')
        self.send(dict(op='end', id=1, generation=0))
        self.assertEqual(self.read()['text'], '写 AnyDive 在右边')
        self.send(dict(op='begin', id=2, generation=0))
        self.send(dict(op='end', id=2, generation=0))
        row = self.read()
        self.assertEqual((row['type'], row['id'], row['text']), ('final', 2, ''))

    def test_qwen_cancel_during_decode_drops_late_text_and_reuses_loaded_model(self):
        import time
        self.qwen_fake(blocking=True)
        self.start('asr')
        self.send(dict(op='begin', id=1, generation=0))
        self.feed_qwen_chunk(1)
        deadline = time.monotonic() + 3
        while not (self.root / 'decoding').exists() and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertTrue((self.root / 'decoding').exists())
        self.send(dict(op='cancel', generation=1))
        self.send(dict(op='begin', id=2, generation=1))
        self.send(dict(op='end', id=2, generation=1))
        # Let the reader observe retirement before releasing the blocked model.
        time.sleep(0.05)
        (self.root / 'release').touch()
        row = self.read()
        self.assertEqual((row['type'], row['id'], row['generation'], row['text']), ('final', 2, 1, ''))
        self.assertFalse(select.select([self.child.stdout], [], [], 0.05)[0])

    def test_asr_progress_arrives_before_blocked_model_and_measures_queue_separately(self):
        import time
        self.qwen_fake(blocking=True)
        self.start('asr', diagnostics=True)
        self.assertTrue(any(p['phase'] == 'import' and p['state'] == 'completed' for p in self.progress))
        self.assertTrue(any(p['phase'] == 'load' and 'durationMs' in p for p in self.progress))
        self.assertTrue(any(p['phase'] == 'warmup' and p.get('chunkMs') == 800 for p in self.progress))
        self.send(dict(op='begin', id=1, generation=0))
        self.feed_qwen_chunk(1)
        start = self.progress_until('feed', 'started')
        self.assertEqual((start['id'], start['generation'], start['inputAudioMs']), (1, 0, 800))
        self.send(dict(op='end', id=1, generation=0))
        received = self.progress_until('end-received', 'queued')
        self.assertGreaterEqual(received['queueDepth'], 1)
        # The separate reader reports the end even while model work is stuck.
        time.sleep(0.06)
        (self.root / 'release').touch()
        self.assertEqual(self.read()['type'], 'partial')
        self.assertEqual(self.read()['type'], 'final')
        feed = next(p for p in self.progress if p['phase'] == 'feed' and p['state'] == 'completed')
        finish = next(p for p in self.progress if p['phase'] == 'finish' and p['state'] == 'started')
        self.assertGreaterEqual(feed['durationMs'], 50)
        self.assertGreaterEqual(finish['queueMs'], 50)
        self.assertEqual(finish['fedAudioMs'], 800)
        self.assertTrue(any(p['phase'] == 'result' and p.get('final') for p in self.progress))
        for row in self.progress:
            self.assertFalse({'text', 'pcm', 'settings', 'path', 'message'} & row.keys())
        self.assertNotIn(str(self.root), json.dumps(self.progress))

    def test_retired_progress_does_not_report_old_inference_as_new_completion(self):
        import time
        self.qwen_fake(blocking=True)
        self.start('asr', diagnostics=True)
        self.send(dict(op='begin', id=1, generation=0))
        self.feed_qwen_chunk(1)
        self.progress_until('feed', 'started')
        self.send(dict(op='cancel', generation=1))
        self.send(dict(op='begin', id=2, generation=1))
        self.send(dict(op='end', id=2, generation=1))
        time.sleep(0.05)
        (self.root / 'release').touch()
        row = self.read()
        self.assertEqual((row['type'], row['id'], row['generation']), ('final', 2, 1))
        self.assertFalse(any(p.get('id') == 1 and p['state'] == 'completed' and
                             p['phase'] in ('feed', 'finish', 'result') for p in self.progress))

    def test_qwen_installer_checks_pinned_data_and_streaming_offline(self):
        import hashlib
        self.qwen_fake()
        # Run the real helper with tiny injected fixture hashes, not checkpoints.
        run = """
import importlib.util, pathlib, sys
spec=importlib.util.spec_from_file_location('installer',sys.argv[1]); module=importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
root=pathlib.Path(sys.argv[2])
module.QWEN_FILES={'config.json': sys.argv[3]}
sys.argv=[sys.argv[1], 'verify', 'qwen3-asr', str(root)]
module.main()
"""
        config = self.root / 'model' / 'config.json'
        config.write_bytes(b'fixture')
        digest = hashlib.sha256(b'fixture').hexdigest()
        env = {**os.environ, 'PYTHONPATH': str(self.root)}
        result = subprocess.run([sys.executable, '-c', run, str(INSTALLER), str(self.root), digest],
                                env=env, capture_output=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr.decode())
        config.write_bytes(b'corrupt')
        result = subprocess.run([sys.executable, '-c', run, str(INSTALLER), str(self.root), digest],
                                env=env, capture_output=True, timeout=10)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('checksum failed', result.stderr.decode())
        self.assertFalse(config.exists(), 'bad cache can be downloaded again on explicit retry')

    def test_tts_four_credits_cancel_and_next_reply(self):
        cli = self.root / 'cosyvoice' / 'cli'
        cli.mkdir(parents=True)
        for p in [cli.parent / '__init__.py', cli / '__init__.py']:
            p.write_text('')
        (cli / 'cosyvoice.py').write_text('''
import numpy as np
class Tensor:
 def detach(self): return self
 def cpu(self): return self
 def numpy(self): return np.zeros(48000, dtype=np.float32)
class AutoModel:
 def __init__(self, **kw): self.sample_rate=24000
 def add_zero_shot_spk(self,*args): return True
 def inference_zero_shot(self,*args,**kwargs):
  assert kwargs['stream'] is True
  assert kwargs['speed'] == 1.0
  yield {'tts_speech':Tensor()}
''')
        self.start('tts')
        self.send(dict(op='speak', id=1, text='你好', rate=1.5))
        rows = [self.read() for _ in range(4)]
        self.assertEqual([r['sequence'] for r in rows], [1, 2, 3, 4])
        self.assertFalse(select.select([self.child.stdout], [], [], 0.1)[0])
        self.send(dict(op='credit', id=1))
        self.assertEqual(self.read()['sequence'], 5)
        self.send(dict(op='cancel', id=1))
        self.send(dict(op='speak', id=2, text='新回复', rate=1))
        row = self.read()
        self.assertEqual((row['id'], row['sequence']), (2, 1))
        self.assertEqual(len(base64.b64decode(row['pcm'])), 2400 * 4)
        self.send(dict(op='cancel', id=1))  # Late retirement of the OLD iterator.
        for _ in range(3):
            self.assertEqual(self.read()['id'], 2)
        self.send(dict(op='credit', id=2))
        self.assertEqual((self.read()['id']), 2)

    def test_explicit_installer_download_then_offline_asr_load(self):
        hub = self.root / 'modelscope' / 'hub'
        hub.mkdir(parents=True)
        (hub / '__init__.py').write_text('')
        (hub / 'callback.py').write_text('''
class ProgressCallback:
 def __init__(self, filename, file_size):
  self.filename, self.file_size = filename, file_size
''')
        (hub.parent / '__init__.py').write_text('''
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
def snapshot_download(repository, revision, local_dir, progress_callbacks):
 assert repository == 'iic/speech_paraformer-large_asr_nat-zh-cn-16k-common-vocab8404-online'
 assert revision == 'master'
 Path(local_dir, 'configuration.json').write_text('fixture')
 def transfer(name):
  progress = progress_callbacks[0](name, 100)
  for _ in range(10): progress.update(10)
  progress.end()
 with ThreadPoolExecutor(max_workers=2) as pool:
  list(pool.map(transfer, ['模型.pt', 'config.json']))
 print('hub output belongs on stderr')
''')
        (self.root / 'funasr.py').write_text('''
import socket
class AutoModel:
 def __init__(self, **kw):
  assert kw['device']=='cpu' and kw['trust_remote_code'] is False
  s=socket.socket()
  try:
   s.connect_ex(('127.0.0.1',9))
   raise AssertionError('verification tried to connect')
  except OSError: pass
  finally: s.close()
 def generate(self, **kw):
  assert kw['is_final'] and len(kw['input'])==9600
''')
        env = {**os.environ, 'PYTHONPATH': str(self.root)}
        for phase in ('download', 'verify'):
            result = subprocess.run([sys.executable, str(INSTALLER), phase, 'asr', str(self.root)],
                                    env=env, capture_output=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr.decode())
            if phase == 'download':
                rows = [json.loads(line.removeprefix('ANYDIVE_INSTALL_PROGRESS '))
                        for line in result.stdout.decode().splitlines()]
                self.assertEqual(rows[-1]['filesDone'], 2)
                self.assertEqual(rows[-1]['activeFiles'], 0)
                self.assertTrue(any(row['bytes'] == 100 for row in rows))
                self.assertTrue(all(row['bytes'] <= row['total'] for row in rows))
                self.assertIn('hub output', result.stderr.decode())
        self.assertTrue((self.root / 'model' / 'configuration.json').exists())

    def test_installer_tts_load_does_not_need_or_invent_voice_consent(self):
        cli = self.root / 'CosyVoice' / 'cosyvoice' / 'cli'
        cli.mkdir(parents=True)
        for p in [cli.parent / '__init__.py', cli / '__init__.py']:
            p.write_text('')
        (cli / 'cosyvoice.py').write_text('''
class AutoModel:
 def __init__(self, **kw):
  assert kw['load_trt'] is False and kw['load_vllm'] is False and kw['fp16'] is False
''')
        result = subprocess.run([sys.executable, str(INSTALLER), 'verify', 'tts', str(self.root)],
                                env={**os.environ, 'PYTHONPATH': str(self.root)},
                                capture_output=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr.decode())


if __name__ == '__main__':
    unittest.main()
