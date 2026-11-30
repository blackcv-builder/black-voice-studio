# Black Voice Studio

Free, unlimited voice cloning and voiceover — 100% in your browser. No sign-up, no server, no limits.

**Made by Black**

## What it does

1. Record or upload 5–15 seconds of your voice.
2. Type a script (English).
3. Generate a voiceover in your cloned voice, preview it in the page, and download it as a high-quality MP3 (or WAV).

## How it works

- The AI engine is [Chatterbox](https://github.com/resemble-ai/chatterbox) by Resemble AI (MIT license), converted to ONNX by [onnx-community](https://huggingface.co/onnx-community/chatterbox-ONNX).
- It runs entirely on your device with [Transformers.js](https://huggingface.co/docs/transformers.js), using WebGPU when available and falling back to CPU (WASM).
- First use downloads the model (~1.5 GB) from the Hugging Face hub; the browser caches it, and later visits work offline.
- MP3 encoding (44.1 kHz, 128 kbps) happens locally with lamejs.
- No audio, text, or any data ever leaves your device.

## Honest limits

- English speech only — the free in-browser engine cannot speak Arabic or other scripts.
- Cloning quality depends on the sample: use 5–15s of clean, noise-free speech.
- Very long scripts are generated in sentence-sized chunks and joined with short pauses.

## Responsible use

Only clone your own voice or a voice you have clear permission to use. Generated audio carries an inaudible watermark (Perth) from the model authors.

## License

Site code: MIT. Model: MIT (Resemble AI). Transformers.js: Apache-2.0.
