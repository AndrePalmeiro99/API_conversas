/**
 * api.ts
 *
 * Handler HTTP compartilhado entre o servidor standalone (server/index.ts)
 * e os middlewares de desenvolvimento/preview do Vite (vite.config.ts).
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import fs from 'node:fs';
import {
  buscarMensagens,
  agruparConversas,
  gerarCsvResumo,
  gerarCsvDetalhado,
} from './banco.ts';

const SEPARADOR_CSV = ';';
// Atenção: na view a direção está invertida — mensagens DO contato vêm como 'Empresa → Contato'
const VALOR_DIRECAO_ENTRADA = 'Empresa → Contato';

function obterConfig() {
  return {
    caminhoBanco: process.env.CAMINHO_BANCO || './backup_conversas_20260818.sqlite',
    corsOrigin: process.env.CORS_ORIGIN || '*',
    apiKey: process.env.API_KEY || '',
    limiteMensagens: Number(process.env.LIMITE_MENSAGENS ?? 0),
  };
}

function aplicarCors(res: ServerResponse, origin: string): void {
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key');
}

function autorizar(req: IncomingMessage, url: URL, apiKey: string): boolean {
  if (!apiKey) return true;
  const auth = req.headers.authorization;
  const bearer = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const headerKey = typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'].trim() : '';
  const queryToken = url.searchParams.get('token')?.trim() || '';
  return bearer === apiKey || headerKey === apiKey || queryToken === apiKey;
}

function responderJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

/** Lê e valida os filtros da query string. */
function lerFiltros(url: URL, limite: number) {
  const filtroNome = (url.searchParams.get('filtro') ?? '').trim();
  const palavraChave = (url.searchParams.get('palavra') ?? '').trim() || null;
  const dataInicio = url.searchParams.get('inicio') || null;
  const dataFim = url.searchParams.get('fim') || null;
  if (!filtroNome && !palavraChave) throw new Error('Informe o nome do contato ou uma palavra-chave.');
  if (dataInicio && dataFim && dataInicio > dataFim) throw new Error('Data de início maior que a data de fim.');
  return { filtroNome, palavraChave, dataInicio, dataFim, limite };
}

/**
 * Trata rotas `/api/*`. Retorna `true` se a requisição foi atendida pela API.
 */
export function tratarRequisicaoApi(req: IncomingMessage, res: ServerResponse): boolean {
  if (!req.url?.startsWith('/api/')) return false;

  const cfg = obterConfig();
  aplicarCors(res, cfg.corsOrigin);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return true;
  }

  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/api/health') {
    responderJson(res, 200, {
      ok: true,
      bancoDisponivel: fs.existsSync(cfg.caminhoBanco),
    });
    return true;
  }

  if (!autorizar(req, url, cfg.apiKey)) {
    responderJson(res, 401, { erro: 'Não autorizado. Informe API_KEY válida.' });
    return true;
  }

  if (!fs.existsSync(cfg.caminhoBanco)) {
    responderJson(res, 503, { erro: `Banco SQLite não encontrado em "${cfg.caminhoBanco}".` });
    return true;
  }

  try {
    const filtros = lerFiltros(url, cfg.limiteMensagens);
    const mensagens = buscarMensagens(cfg.caminhoBanco, filtros);
    const conversas = agruparConversas(mensagens);

    if (url.pathname === '/api/conversas') {
      responderJson(res, 200, {
        valorEntrada: VALOR_DIRECAO_ENTRADA,
        totalMensagens: mensagens.length,
        limiteAtingido: cfg.limiteMensagens > 0 && mensagens.length >= cfg.limiteMensagens,
        conversas,
      });
      return true;
    }

    if (url.pathname === '/api/csv') {
      const detalhado = url.searchParams.get('modo') === 'detalhado';
      const csv = detalhado
        ? gerarCsvDetalhado(conversas, SEPARADOR_CSV, VALOR_DIRECAO_ENTRADA)
        : gerarCsvResumo(conversas, SEPARADOR_CSV, VALOR_DIRECAO_ENTRADA);
      const nome = detalhado ? 'conversas_detalhado.csv' : 'conversas.csv';
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${nome}"`);
      res.end(csv);
      return true;
    }

    responderJson(res, 404, { erro: 'Rota não encontrada.' });
  } catch (erro) {
    responderJson(res, 400, { erro: (erro as Error).message });
  }

  return true;
}

