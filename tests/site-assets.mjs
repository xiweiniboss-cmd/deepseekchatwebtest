import { readFile } from 'node:fs/promises';

export const siteAssets = {
  async fetch(request) {
    if (new URL(request.url).pathname !== '/brake-sensitive-words.txt') return new Response('asset');
    const words = await readFile(new URL('../brake-sensitive-words.txt', import.meta.url));
    return new Response(words, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  },
};
