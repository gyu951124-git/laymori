import { cp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import electronPath from 'electron';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const releaseRoot = path.join(root, 'release');
const target = path.join(releaseRoot, 'Laymori-win32-x64');
if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('This packaging script targets Windows x64.');
// Only replace this generated package; never remove the source workspace.
if (path.dirname(target) !== releaseRoot || path.basename(target) !== 'Laymori-win32-x64') throw new Error('Invalid package output path');
await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });
await cp(path.dirname(electronPath), target, { recursive: true });
await rename(path.join(target, 'electron.exe'), path.join(target, 'Laymori.exe'));
const appDir = path.join(target, 'resources', 'app');
await mkdir(path.join(appDir, 'dist-electron'), { recursive: true });
await cp(path.join(root, 'dist'), path.join(appDir, 'dist'), { recursive: true });
await cp(path.join(root, 'dist-electron', 'preload.cjs'), path.join(appDir, 'dist-electron', 'preload.cjs'));
// Bundle every runtime dependency, so the distributed app needs neither Node nor npm.
await build({ absWorkingDir: root, entryPoints: ['electron/main.ts'], outfile: path.join(appDir, 'dist-electron', 'main.cjs'), bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'], minify: false });
const metadata = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
await writeFile(path.join(appDir, 'package.json'), JSON.stringify({ name: 'laymori', productName: 'Laymori', version: metadata.version, main: 'dist-electron/main.cjs' }, null, 2));
await cp(path.join(root, 'README.md'), path.join(target, 'README.md'));
console.log(`Packaged: ${path.join(target, 'Laymori.exe')}`);
