/// <reference lib="webworker" />
// 重い画像処理を画面と別のスレッドで行う。
import { pickSharpest, processPhoto, type Img, type ProcessInput } from './core';

export type WorkerRequest =
  | { id: number; kind: 'process'; input: ProcessInput }
  | { id: number; kind: 'sharpest'; imgs: Img[] };

declare const self: DedicatedWorkerGlobalScope;

self.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const req = e.data;
  try {
    if (req.kind === 'process') {
      const out = processPhoto(req.input);
      self.postMessage({ id: req.id, ok: true, result: out }, [out.aligned.data.buffer]);
    } else {
      self.postMessage({ id: req.id, ok: true, result: pickSharpest(req.imgs) });
    }
  } catch (err) {
    self.postMessage({ id: req.id, ok: false, error: String((err as Error)?.message ?? err) });
  }
};
