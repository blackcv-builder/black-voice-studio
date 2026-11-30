// Black Voice Studio - TTS inference worker
// Chatterbox TTS (MIT license, Resemble AI) running 100% client-side
// via Transformers.js (WebGPU with WASM fallback).
import { ChatterboxModel, AutoProcessor, Tensor } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.0.0-next.2';

const MODEL_ID = 'onnx-community/chatterbox-ONNX';

let model = null;
let processor = null;
const speakerCache = new Map();

async function checkWebGPU() {
  if (!navigator.gpu) return { available: false, reason: 'WebGPU not supported by this browser' };
  try {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return { available: false, reason: 'No GPU adapter found' };
    return { available: true };
  } catch (e) {
    return { available: false, reason: e.message };
  }
}

// Only the language model has quantized variants; the rest are fp32 only.
const DTYPE_CONFIGS = {
  wasm: {
    embed_tokens: 'fp32',
    speech_encoder: 'fp32',
    language_model: 'q4',
    conditional_decoder: 'fp32',
  },
  webgpu: {
    embed_tokens: 'fp32',
    speech_encoder: 'fp32',
    language_model: 'q4f16',
    conditional_decoder: 'fp32',
  },
};

async function load(data) {
  const { device } = data || {};
  const webgpu = await checkWebGPU();
  const useDevice = device || (webgpu.available ? 'webgpu' : 'wasm');
  const useDtype = DTYPE_CONFIGS[useDevice] || DTYPE_CONFIGS.wasm;

  self.postMessage({ type: 'load:device', data: { device: useDevice, webgpu: webgpu.available, reason: webgpu.reason || null } });

  processor = await AutoProcessor.from_pretrained(MODEL_ID);

  model = await ChatterboxModel.from_pretrained(MODEL_ID, {
    device: useDevice,
    dtype: useDtype,
    progress_callback: (progress) => {
      self.postMessage({ type: 'load:progress', data: progress });
    },
  });

  self.postMessage({ type: 'load:complete', data: { device: useDevice, webgpu: webgpu.available } });
}

async function encodeSpeaker(data) {
  const { id, audioData } = data;
  if (!model) throw new Error('Model not loaded');

  const audioFloat32 = new Float32Array(audioData);
  const audioTensor = new Tensor('float32', audioFloat32, [1, audioFloat32.length]);
  const result = await model.encode_speech(audioTensor);
  speakerCache.set(id, result);

  self.postMessage({ type: 'encode_speaker:complete', data: { id } });
}

async function generate(data) {
  const { text, speakerId, exaggeration = 0.5, maxNewTokens = 256 } = data;
  if (!model || !processor) throw new Error('Model not loaded');

  const speakerEmbeddings = speakerCache.get(speakerId);
  if (!speakerEmbeddings) throw new Error(`Speaker "${speakerId}" not found in cache`);

  const inputs = await processor._call(text);

  const waveform = await model.generate({
    ...inputs,
    ...speakerEmbeddings,
    exaggeration,
    max_new_tokens: maxNewTokens,
  });

  const waveformData = waveform.data;
  const buffer = waveformData.buffer.slice(
    waveformData.byteOffset,
    waveformData.byteOffset + waveformData.byteLength,
  );

  self.postMessage({ type: 'generate:complete', data: { waveform: buffer } }, [buffer]);
}

self.addEventListener('message', async (e) => {
  const { type, data } = e.data;
  try {
    switch (type) {
      case 'check_webgpu': {
        const result = await checkWebGPU();
        self.postMessage({ type: 'check_webgpu:complete', data: result });
        break;
      }
      case 'load':
        await load(data);
        break;
      case 'encode_speaker':
        await encodeSpeaker(data);
        break;
      case 'generate':
        await generate(data);
        break;
      default:
        self.postMessage({ type: 'error', data: { message: `Unknown type: ${type}` } });
    }
  } catch (err) {
    self.postMessage({ type: 'error', data: { message: err.message, stack: err.stack } });
  }
});
