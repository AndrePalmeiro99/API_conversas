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
  listarTodasConversas,
  buscarConversaPorId,
  gerarTodasConversas,
  type OpcoesTodasConversas,
  type OpcoesStreamConversas,
} from './banco.ts';
import {
  ehNavegador,
  executarDiagnostico,
  renderizarHtmlStatus,
} from './status.ts';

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

function responderHtml(res: ServerResponse, status: number, html: string): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(html);
}

/** Lê e valida os filtros da query string para busca legada/CSV. */
function lerFiltros(url: URL, limite: number) {
  const filtroNome = (url.searchParams.get('filtro') ?? '').trim();
  const palavraChave = (url.searchParams.get('palavra') ?? '').trim() || null;
  const dataInicio = url.searchParams.get('inicio') || null;
  const dataFim = url.searchParams.get('fim') || null;
  if (!filtroNome && !palavraChave) throw new Error('Informe o nome do contato ou uma palavra-chave.');
  if (dataInicio && dataFim && dataInicio > dataFim) throw new Error('Data de início maior que a data de fim.');
  return { filtroNome, palavraChave, dataInicio, dataFim, limite };
}

/** Normaliza datas em YYYY-MM-DD[ HH:MM[:SS]] (ou com T). */
function normalizarData(valor: string | null, fimDia: boolean): string | null {
  if (!valor || !valor.trim()) return null;
  const limpo = valor.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(limpo)) {
    return `${limpo} ${fimDia ? '23:59:59' : '00:00:00'}`;
  }
  const comEspaco = limpo.replace('T', ' ');
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(comEspaco)) {
    return `${comEspaco}:00`;
  }
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(comEspaco)) {
    return comEspaco;
  }
  throw new Error(`Data inválida: "${valor}". Use YYYY-MM-DD ou YYYY-MM-DD HH:MM:SS.`);
}

function lerInteiro(
  valor: string | null,
  padrao: number,
  min: number,
  max: number,
  nome: string
): number {
  if (valor === null || valor.trim() === '') return padrao;
  const n = Number(valor);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`Parâmetro "${nome}" deve ser um inteiro entre ${min} e ${max}.`);
  }
  return n;
}

function lerBooleano(valor: string | null): boolean {
  if (!valor) return false;
  const v = valor.trim().toLowerCase();
  return v === 'true' || v === '1' || v === 'sim';
}

function lerOrdem(valor: string | null): 'asc' | 'desc' {
  if (!valor || !valor.trim()) return 'desc';
  const v = valor.trim().toLowerCase();
  if (v === 'asc' || v === 'desc') return v;
  throw new Error('Parâmetro "ordem" deve ser "asc" ou "desc".');
}

function lerOpcoesTodas(url: URL): OpcoesTodasConversas {
  const pagina = lerInteiro(url.searchParams.get('pagina'), 1, 1, Number.MAX_SAFE_INTEGER, 'pagina');
  const porPaginaParam = url.searchParams.get('porPagina') ?? url.searchParams.get('limite');
  const porPagina = lerInteiro(porPaginaParam, 50, 1, 500, 'porPagina');
  const incluirMensagens = lerBooleano(url.searchParams.get('incluirMensagens'));
  const ordem = lerOrdem(url.searchParams.get('ordem'));
  const status = url.searchParams.get('status')?.trim() || null;
  const dataInicio = normalizarData(url.searchParams.get('inicio'), false);
  const dataFim = normalizarData(url.searchParams.get('fim'), true);
  if (dataInicio && dataFim && dataInicio > dataFim) {
    throw new Error('Data de início maior que a data de fim.');
  }
  return { pagina, porPagina, incluirMensagens, ordem, status, dataInicio, dataFim };
}

function lerOpcoesStream(url: URL): OpcoesStreamConversas {
  const incluirMensagens = lerBooleano(url.searchParams.get('incluirMensagens'));
  const ordem = lerOrdem(url.searchParams.get('ordem'));
  const status = url.searchParams.get('status')?.trim() || null;
  const dataInicio = normalizarData(url.searchParams.get('inicio'), false);
  const dataFim = normalizarData(url.searchParams.get('fim'), true);
  if (dataInicio && dataFim && dataInicio > dataFim) {
    throw new Error('Data de início maior que a data de fim.');
  }
  const limite = lerInteiro(url.searchParams.get('limite'), 0, 0, Number.MAX_SAFE_INTEGER, 'limite');
  return { incluirMensagens, ordem, status, dataInicio, dataFim, limite };
}

async function responderStreamTodas(
  res: ServerResponse,
  caminhoBanco: string,
  opcoes: OpcoesStreamConversas
): Promise<void> {
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');

  let encerrado = false;
  res.on('close', () => {
    encerrado = true;
  });

  const gen = gerarTodasConversas(caminhoBanco, opcoes);
  try {
    for (const conversa of gen) {
      if (encerrado || res.destroyed) break;
      const podeContinuar = res.write(`${JSON.stringify(conversa)}\n`);
      if (!podeContinuar) {
        await new Promise<void>((resolve) => {
          const aoDrenar = () => {
            res.off('close', aoFechar);
            resolve();
          };
          const aoFechar = () => {
            res.off('drain', aoDrenar);
            resolve();
          };
          res.once('drain', aoDrenar);
          res.once('close', aoFechar);
        });
      }
    }
  } finally {
    gen.return(undefined);
    if (!res.destroyed && !res.writableEnded) {
      res.end();
    }
  }
}

function catalogoEndpoints() {
  return {
    ok: true,
    descricao: 'API de leitura de conversas do backup SQLite.',
    endpoints: [
      { metodo: 'GET', rota: '/', descricao: 'Interface web de visualização e exportação CSV (quando buildada em dist/).' },
      { metodo: 'GET', rota: '/api', descricao: 'Lista os endpoints disponíveis (ou status em HTML no navegador).' },
      {
        metodo: 'GET',
        rota: '/api/status',
        descricao: 'Diagnóstico detalhado dos recursos da API (HTML no navegador ou JSON).',
      },
      { metodo: 'GET', rota: '/api/health', descricao: 'Status da API e disponibilidade do banco.' },
      {
        metodo: 'GET',
        rota: '/api/conversas/todas',
        descricao: 'Lista todas as conversas do backup com paginação.',
        parametros: ['pagina', 'porPagina', 'incluirMensagens', 'ordem', 'status', 'inicio', 'fim'],
      },
      {
        metodo: 'GET',
        rota: '/api/conversas/todas/stream',
        descricao: 'Transmite todas as conversas do backup em NDJSON (uma linha JSON por conversa).',
        parametros: ['incluirMensagens', 'ordem', 'status', 'inicio', 'fim', 'limite'],
      },
      {
        metodo: 'GET',
        rota: '/api/conversas/:id',
        descricao: 'Retorna uma conversa específica com todas as suas mensagens.',
      },
      {
        metodo: 'GET',
        rota: '/api/conversas',
        descricao: 'Com filtro/palavra busca mensagens filtradas (formato legado); sem filtro pagina todas as conversas.',
        parametros: ['filtro', 'palavra', 'inicio', 'fim', 'pagina', 'porPagina', 'incluirMensagens', 'ordem', 'status'],
      },
      {
        metodo: 'GET',
        rota: '/api/csv',
        descricao: 'Exporta conversas filtradas em CSV (resumo ou detalhado).',
        parametros: ['modo', 'filtro', 'palavra', 'inicio', 'fim'],
      },
    ],
  };
}

/**
 * Trata rotas `/api` e `/api/*`. Retorna `true` se a requisição foi atendida pela API.
 */
export function tratarRequisicaoApi(req: IncomingMessage, res: ServerResponse): boolean {
  if (!req.url) return false;

  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  if (pathname !== '/api' && !pathname.startsWith('/api/')) return false;

  const cfg = obterConfig();
  aplicarCors(res, cfg.corsOrigin);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return true;
  }

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET, OPTIONS');
    responderJson(res, 405, { erro: 'Método não permitido. Use GET.' });
    return true;
  }

  if (pathname === '/api') {
    if (ehNavegador(req, url)) {
      const relatorio = executarDiagnostico({
        caminhoBanco: cfg.caminhoBanco,
        apiKeyConfigurada: Boolean(cfg.apiKey),
      });
      responderHtml(res, relatorio.ok ? 200 : 503, renderizarHtmlStatus(relatorio));
      return true;
    }
    responderJson(res, 200, catalogoEndpoints());
    return true;
  }

  if (pathname === '/api/status') {
    const relatorio = executarDiagnostico({
      caminhoBanco: cfg.caminhoBanco,
      apiKeyConfigurada: Boolean(cfg.apiKey),
    });
    const status = relatorio.ok ? 200 : 503;
    if (ehNavegador(req, url)) {
      responderHtml(res, status, renderizarHtmlStatus(relatorio));
    } else {
      responderJson(res, status, relatorio);
    }
    return true;
  }

  if (pathname === '/api/health') {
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
    if (pathname === '/api/conversas/todas') {
      const opcoes = lerOpcoesTodas(url);
      const resultado = listarTodasConversas(cfg.caminhoBanco, opcoes);
      responderJson(res, 200, {
        valorEntrada: VALOR_DIRECAO_ENTRADA,
        ...resultado,
      });
      return true;
    }

    if (pathname === '/api/conversas/todas/stream') {
      const opcoes = lerOpcoesStream(url);
      void responderStreamTodas(res, cfg.caminhoBanco, opcoes).catch((erro) => {
        if (!res.headersSent) {
          responderJson(res, 500, { erro: (erro as Error).message });
        } else if (!res.destroyed) {
          res.destroy(erro as Error);
        }
      });
      return true;
    }

    if (pathname === '/api/conversas') {
      const filtroNome = (url.searchParams.get('filtro') ?? '').trim();
      const palavraChave = (url.searchParams.get('palavra') ?? '').trim();

      if (!filtroNome && !palavraChave) {
        const opcoes = lerOpcoesTodas(url);
        const resultado = listarTodasConversas(cfg.caminhoBanco, opcoes);
        responderJson(res, 200, {
          valorEntrada: VALOR_DIRECAO_ENTRADA,
          ...resultado,
        });
        return true;
      }

      const filtros = lerFiltros(url, cfg.limiteMensagens);
      const mensagens = buscarMensagens(cfg.caminhoBanco, filtros);
      const conversas = agruparConversas(mensagens);
      responderJson(res, 200, {
        valorEntrada: VALOR_DIRECAO_ENTRADA,
        totalMensagens: mensagens.length,
        limiteAtingido: cfg.limiteMensagens > 0 && mensagens.length >= cfg.limiteMensagens,
        conversas,
      });
      return true;
    }

    if (pathname.startsWith('/api/conversas/')) {
      const segmento = pathname.slice('/api/conversas/'.length);
      if (!segmento || segmento.includes('/')) {
        responderJson(res, 404, { erro: 'Rota não encontrada. Consulte GET /api.' });
        return true;
      }
      let id: string;
      try {
        id = decodeURIComponent(segmento);
      } catch {
        responderJson(res, 400, { erro: 'ID de conversa inválido.' });
        return true;
      }
      const conversa = buscarConversaPorId(cfg.caminhoBanco, id);
      if (!conversa) {
        responderJson(res, 404, { erro: `Conversa "${id}" não encontrada.` });
        return true;
      }
      responderJson(res, 200, {
        valorEntrada: VALOR_DIRECAO_ENTRADA,
        conversa,
      });
      return true;
    }

    if (pathname === '/api/csv') {
      const filtros = lerFiltros(url, cfg.limiteMensagens);
      const mensagens = buscarMensagens(cfg.caminhoBanco, filtros);
      const conversas = agruparConversas(mensagens);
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

    responderJson(res, 404, { erro: 'Rota não encontrada. Consulte GET /api.' });
  } catch (erro) {
    responderJson(res, 400, { erro: (erro as Error).message });
  }

  return true;
}

