/**
 * index.ts
 *
 * Servidor HTTP standalone exclusivo para a API de conversas.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { tratarRequisicaoApi } from './api.ts';

if (fs.existsSync('.env')) {
  process.loadEnvFile?.('.env');
}

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

/** Cria uma instância do servidor HTTP da API (reutilizável em testes ou código externo). */
export function criarServidorApi(): http.Server {
  return http.createServer((req, res) => {
    tratarRequisicaoApi(req, res);
  });
}

const executadoDiretamente =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (executadoDiretamente) {
  const server = criarServidorApi();
  server.listen(PORT, HOST, () => {
    const base = `http://${HOST}:${PORT}`;
    console.log(`API de conversas rodando em ${base}`);
    console.log(`  GET ${base}/api`);
    console.log(`  GET ${base}/api/status`);
    console.log(`  GET ${base}/api/health`);
    console.log(`  GET ${base}/api/conversas/todas`);
    console.log(`  GET ${base}/api/conversas/todas/stream`);
    console.log(`  GET ${base}/api/conversas/:id`);
    console.log(`  GET ${base}/api/conversas`);
    console.log(`  GET ${base}/api/csv`);
  });
}
