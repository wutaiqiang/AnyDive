const { parentPort, workerData } = require("node:worker_threads");
const sherpa = require("sherpa-onnx-node");
const { asrConfig, ttsConfig } = require("./local-voice");

// Native inference stays off Electron's UI thread. No audio or transcript files
// are written by recognition; only final utterances can reach task submission.
try {
  if (workerData.mode === "asr") {
    const recognizer = new sherpa.OnlineRecognizer(asrConfig(workerData.root));
    let stream,
      id,
      generation,
      previous = "";
    const result = (final = false) => {
      while (recognizer.isReady(stream)) recognizer.decode(stream);
      const text = recognizer.getResult(stream).text.trim();
      if (final || text !== previous)
        parentPort.postMessage({
          type: final ? "final" : "partial",
          id,
          generation,
          text,
        });
      previous = text;
    };
    parentPort.on("message", (event) => {
      try {
        if (event.type === "cancel") {
          stream = null;
          return;
        }
        if (event.type === "begin") {
          stream = recognizer.createStream();
          id = event.id;
          generation = event.generation;
          previous = "";
        }
        if (!stream || id !== event.id || generation !== event.generation)
          return;
        if (event.type === "audio") {
          const bytes = Buffer.from(event.chunk);
          const samples = new Float32Array(bytes.length / 2);
          for (let i = 0; i < samples.length; i++)
            samples[i] = bytes.readInt16LE(i * 2) / 32768;
          stream.acceptWaveform({ samples, sampleRate: 24000 });
          result();
          parentPort.postMessage({ type: "writable", generation });
        }
        if (event.type === "end") {
          stream.acceptWaveform({
            samples: new Float32Array(12000),
            sampleRate: 24000,
          });
          stream.inputFinished();
          result(true);
          stream = null;
        }
      } catch {
        parentPort.postMessage({ type: "error" });
      }
    });
  } else {
    const tts = new sherpa.OfflineTts(ttsConfig(workerData.root));
    parentPort.on("message", (event) => {
      try {
        if (
          event.type !== "say" ||
          typeof event.text !== "string" ||
          event.text.length > 400
        )
          throw Error("Invalid request");
        const audio = tts.generate({
          text: event.text,
          sid: 3,
          speed: 1,
          // Electron's V8 sandbox requires buffers owned by the JS engine.
          enableExternalBuffer: false,
        });
        // Copy native memory before transferring ownership to the caller.
        const samples = new Float32Array(audio.samples);
        if (!samples.length || !Number.isFinite(audio.sampleRate))
          throw Error("No speech generated");
        parentPort.postMessage(
          {
            type: "audio",
            id: event.id,
            sampleRate: audio.sampleRate,
            samples,
          },
          [samples.buffer],
        );
      } catch {
        parentPort.postMessage({ type: "error", id: event.id });
      }
    });
  }
  parentPort.postMessage({ type: "ready" });
} catch {
  parentPort.postMessage({ type: "error" });
}
