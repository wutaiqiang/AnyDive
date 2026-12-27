const { parentPort } = require("node:worker_threads");
const { Silero } = require("./silero-core");
let vad;
let serial = Silero.create().then((instance) => {
  vad = instance;
  parentPort.postMessage({ ready: true });
});
const failed = () => parentPort.postMessage({ error: true });
serial.catch(failed);
parentPort.on("message", (message) => {
  serial = serial.then(async () => {
    if (message?.reset === true) {
      vad.reset();
      return;
    }
    if (
      !Number.isSafeInteger(message?.id) ||
      message.samples?.byteLength !== 960
    )
      throw Error("Invalid VAD frame");
    const probability = await vad.score(Buffer.from(message.samples));
    parentPort.postMessage({ id: message.id, probability });
  });
  serial.catch(failed);
});
