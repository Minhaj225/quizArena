// Serves the built web app like Vercel does: files as they are, index.html for every other path.
// usage: node serve.mjs <folder> <port>
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';

const [folder, port] = process.argv.slice(2);
const root = path.resolve(folder);
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
};
if (!existsSync(path.join(root, 'index.html'))) throw new Error(`${root}: run ./build.sh first`);

createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  const asked = path.join(root, path.normalize(pathname));
  const exists = existsSync(asked) && statSync(asked).isFile();
  const file = exists ? asked : path.join(root, 'index.html');
  res.setHeader('content-type', TYPES[path.extname(file)] ?? 'application/octet-stream');
  createReadStream(file).pipe(res);
}).listen(Number(port), 'localhost');
