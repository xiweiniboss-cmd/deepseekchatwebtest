import { pressureIntervalMs, sampleSitePressure } from '../../_worker.js';

const intervalMs = pressureIntervalMs();
const currentSlot = () => Math.floor(Date.now() / intervalMs);

// 重复初始化不能推迟已安排的采样。
export async function ensureAlarm(storage) {
  const existing = await storage.getAlarm();
  if (existing !== null) return existing;
  const next = (currentSlot() + 1) * intervalMs;
  await storage.setAlarm(next);
  return next;
}

export async function onAlarm(storage, db) {
  const slot = currentSlot();
  // 先安排下一次，再访问 D1。即使本轮失败也不影响下一轮，且不会累积延迟。
  await storage.setAlarm((slot + 1) * intervalMs);
  let lastError;
  for (const delay of [0, 1000, 3000]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    if (currentSlot() !== slot) return;
    try {
      await sampleSitePressure(db, 'clock:' + slot);
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}
