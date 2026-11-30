import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { spawnSync } from 'node:child_process';

const SCRIPT_EXTENSIONS = /\.(?:js|cjs|mjs)$/;
const SKIP_DIRECTORIES = new Set(['node_modules', '.git', '.codex', '.agents']);

function scriptFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return SKIP_DIRECTORIES.has(entry.name) ? [] : scriptFiles(path);
    return SCRIPT_EXTENSIONS.test(entry.name) ? [path] : [];
  });
}

const files = scriptFiles(process.cwd());
for (const path of files) {
  const result = spawnSync(process.execPath, ['--check', path], { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    console.error(`语法检查失败：${relative(process.cwd(), path)}\n${result.stderr}`);
    process.exit(result.status ?? 1);
  }
}
console.log(`语法检查通过：${files.length} 个脚本文件`);
