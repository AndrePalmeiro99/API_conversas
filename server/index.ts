/**
 * index.ts
 *
 * Servidor HTTP standalone de produção para o Easypanel.
 * Atende as rotas `/api/*` e, se `dist/` existir, serve o front-end buildado.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { tratarRequisicaoApi } from './api.ts';

if (fs.existsSync('.env')) {
  process.loadEnvFile?.('.env');
}

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const DIST_DIR = path.resolve('dist');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

function servirArquivoEstatico(reqUrl: string, res: http.ServerResponse): void {
  if (!fs.existsSync(DIST_DIR)) {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ erro: 'Rota não encontrada. Use /api/conversas, /api/csv ou /api/health.' }));
    return;
  }

  const pathname = new URL(reqUrl, 'http://localhost').pathname;
  const relativo = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  let alvo = path.resolve(DIST_DIR, relativo);

  // Evita directory traversal fora de dist/
  if (!alvo.startsWith(DIST_DIR + path.sep) && alvo !== DIST_DIR) {
    res.statusCode = 403;
    res.end('Acesso negado.');
    return;
  }

  if (!fs.existsSync(alvo) || fs.statSync(alvo).isDirectory()) {
    alvo = path.join(DIST_DIR, 'index.html');
  }

  if (!fs.existsSync(alvo)) {
    res.statusCode = 404;
    res.end('Não encontrado.');
    return;
  }

  const ext = path.extname(alvo).toLowerCase();
  res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
  fs.createReadStream(alvo).pipe(res);
}

const server = http.createServer((req, res) => {
  if (tratarRequisicaoApi(req, res)) return;
  servirArquivoEstatico(req.url || '/', res);
});

server.listen(PORT, HOST, () => {
  console.log(`API de conversas rodando em http://${HOST}:${PORT}`);
});

