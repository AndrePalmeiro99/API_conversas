/**
 * index.ts
 *
 * Servidor HTTP standalone de produção para o Easypanel.
 * Atende as rotas `/api` e `/api/*` e, se `dist/` existir, serve o front-end buildado.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { tratarRequisicaoApi } from './api.ts';
import { resumoConexao } from './banco.ts';
import { ehNavegador, executarDiagnostico, renderizarHtmlStatus } from './status.ts';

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

function servirArquivoEstatico(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  distDir: string
): void {
  const url = new URL(req.url || '/', 'http://localhost');
  const pathname = url.pathname;

  if (!fs.existsSync(distDir)) {
    if (pathname === '/' && ehNavegador(req, url)) {
      void executarDiagnostico({
        databaseUrl: (process.env.DATABASE_URL || '').trim(),
        apiKeyConfigurada: Boolean(process.env.API_KEY),
      })
        .then((relatorio) => {
          res.statusCode = relatorio.ok ? 200 : 503;
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.end(renderizarHtmlStatus(relatorio));
        })
        .catch((erro) => {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ erro: (erro as Error).message }));
        });
      return;
    }

    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(
      JSON.stringify({
        erro: 'Interface não buildada (dist/ ausente). Rode "npm run build" ou use /api, /api/status, /api/health, /api/conversas/todas, /api/conversas/todas/stream, /api/conversas/:id, /api/conversas ou /api/csv.',
      })
    );
    return;
  }

  const relativo = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  let alvo = path.resolve(distDir, relativo);

  // Evita directory traversal fora de dist/
  if (!alvo.startsWith(DIST_DIR_CHECK(distDir)) && alvo !== distDir) {
    res.statusCode = 403;
    res.end('Acesso negado.');
    return;
  }

  if (!fs.existsSync(alvo) || fs.statSync(alvo).isDirectory()) {
    alvo = path.join(distDir, 'index.html');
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

function DIST_DIR_CHECK(distDir: string): string {
  return distDir.endsWith(path.sep) ? distDir : distDir + path.sep;
}

/** Cria uma instância do servidor HTTP da API + front-end buildado (reutilizável em testes ou código externo). */
export function criarServidorApi(opcoes: { distDir?: string } = {}): http.Server {
  const distDir = path.resolve(opcoes.distDir ?? DIST_DIR);
  return http.createServer((req, res) => {
    if (tratarRequisicaoApi(req, res)) return;
    servirArquivoEstatico(req, res, distDir);
  });
}

const executadoDiretamente =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (executadoDiretamente) {
  const server = criarServidorApi();
  server.listen(PORT, HOST, () => {
    const base = `http://${HOST}:${PORT}`;
    const databaseUrl = (process.env.DATABASE_URL || '').trim();
    const modoBanco = databaseUrl
      ? `PostgreSQL (${resumoConexao(databaseUrl)})`
      : 'PostgreSQL (DATABASE_URL não configurada)';
    console.log(`API e interface rodando em ${base} · banco: ${modoBanco}`);
    console.log(`  GET ${base}/`);
    console.log(`  GET ${base}/api`);
    console.log(`  GET ${base}/api/status`);
    console.log(`  GET ${base}/api/health`);
    console.log(`  GET ${base}/api/conversas/todas`);
    console.log(`  GET ${base}/api/conversas/todas/stream`);
    console.log(`  GET ${base}/api/conversas/:id`);
    console.log(`  GET ${base}/api/conversas/:id/pdf`);
    console.log(`  GET ${base}/api/conversas`);
    console.log(`  GET ${base}/api/csv`);
    console.log(`  GET ${base}/api/pdf`);
  });
}
