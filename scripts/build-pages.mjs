// 用 Node 内置模块生成 Pages 发布目录。仓库中的测试、脚本和独立 Worker 不作为站点文件。
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const assets = [
  'vendor/number-flow.0.6.2.js',
  'admin.html', 'admin-closure.css', 'admin-console.js', 'admin-monitor.js',
  'closure-on-cola.css', 'weekly-quota.css', 'pet-feedback.css', 'pet-feedback.js', 'chat-tools.js',
  'dsh-closure-pet.web.js', 'pressure-panel.js', 'bg-closure-v2.jpg', 'favicon.ico',
  'brake-sensitive-words.txt', 'dsh-closure/LICENSE', 'dsh-closure/NOTICE.md',
  'dsh-closure/assets/fonts/OFL.txt', 'dsh-closure/assets/voice/manifest.json',
  'fonts/FONT-NOTICE.md', 'fonts/LICENSE-FONT',
  'welcome/entry.css', 'welcome/entry.js', 'welcome/motion.js', 'welcome/pixel-clicks.js',
];

export function buildPages(out) {
  function copy(src, dest = src) {
    const file = join(out, dest);
    mkdirSync(dirname(file), { recursive:true });
    copyFileSync(join(root, src), file);
  }
  function copyMedia(dir) {
    for (const entry of readdirSync(join(root, dir), {withFileTypes:true})) {
      if (entry.name.startsWith('.')) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) copyMedia(path);
      else if (entry.isFile() && /\.(?:webm|mp4|webp|svg|woff2|ogg|mp3)$/.test(entry.name)) copy(path);
    }
  }
  for (const path of assets) copy(path);
  for (const dir of ['welcome', 'sounds', 'fonts', 'dsh-closure/assets']) copyMedia(dir);

  // 本地用分文件脚本，生产按 HTML 原有加载顺序合并，保持全局 API 和事件绑定时机。
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  const clientScripts = /(?:<script src="\/client\/[\w-]+\.js"><\/script>\s*)+/g;
  const blocks = html.match(clientScripts);
  if (blocks?.length !== 1) throw Error('首页应用脚本应连续加载');
  const sources = [...blocks[0].matchAll(/src="\/(client\/[\w-]+\.js)"/g)];
  const app = sources.map(([, file]) => readFileSync(join(root, file), 'utf8')).join('\n;\n');
  const version = createHash('sha256').update(app).digest('hex').slice(0, 12);
  const url = '/chat-app.js?v=' + version;
  writeFileSync(join(out, 'chat-app.js'), app);
  const page = html.replace(blocks[0], '<script src="' + url + '"></script>\n')
    .replace('</head>', '<link rel="preload" as="script" href="' + url + '">\n</head>');
  writeFileSync(join(out, 'index.html'), page);

  // Pages 高级模式下 _worker.js 是模块目录，内部文件不作为静态资源上传。
  copy('_worker.js', '_worker.js/index.js');
  for (const file of ['shared.js', 'pricing.js', 'weather.js', 'search-agent.js', 'live-chat.js', 'games.js']) {
    copy('server/' + file, '_worker.js/server/' + file);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dist = join(root, 'dist');
  rmSync(dist, {recursive:true, force:true});
  buildPages(dist);
  console.log('Pages 发布目录已生成 dist/');
}
