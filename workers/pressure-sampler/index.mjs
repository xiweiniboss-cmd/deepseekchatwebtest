import { DurableObject } from 'cloudflare:workers';
import { ensureAlarm, onAlarm } from './clock.mjs';

export class PressureClock extends DurableObject {
  async ensure() {
    return ensureAlarm(this.ctx.storage);
  }

  async alarm() {
    await onAlarm(this.ctx.storage, this.env.DB);
  }
}

// 只在首次部署时临时绑定随机密钥。初始化只安排闹钟，不接受外部样本或指定时间。
export default {
  async fetch(request, env) {
    if (!env.BOOTSTRAP_TOKEN || request.method !== 'POST' ||
        new URL(request.url).pathname !== '/ensure' ||
        request.headers.get('Authorization') !== 'Bearer ' + env.BOOTSTRAP_TOKEN) {
      return new Response(null, { status: 404 });
    }
    const next = await env.CLOCK.getByName('deepseekchatkele').ensure();
    return Response.json({ next }, { headers: { 'Cache-Control': 'no-store' } });
  },
};
