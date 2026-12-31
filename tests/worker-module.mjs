// 仅故障注入和历史版本对比需要访问未导出的记账函数。
// data URL 没有相对路径基准，先把当前 Worker 的模块引用解析到本地。
import { readFileSync } from 'node:fs';

const entry = new URL('../_worker.js', import.meta.url);
export function loadWorker(names, id = '', source = readFileSync(entry, 'utf8')) {
  const code = String(source).replace(/from '(\.\/server\/[\w.-]+)'/g,
    (_, path) => "from '" + new URL(path, entry).href + "'");
  const body = names ? code + '\nexport {' + names + '};' : code;
  return import('data:text/javascript;base64,' + Buffer.from(body).toString('base64') + '#' + id);
}
