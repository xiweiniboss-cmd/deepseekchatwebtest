import { readFile } from 'node:fs/promises';

export const siteAssets = {
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/admin') {
      const html = await readFile(new URL('../admin.html', import.meta.url));
      return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }
    if (path !== '/brake-sensitive-words.txt') return new Response('asset');
    const words = await readFile(new URL('../brake-sensitive-words.txt', import.meta.url));
    return new Response(words, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  },
};
