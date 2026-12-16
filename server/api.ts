/**
 * api.ts
 *
 * Handler HTTP compartilhado entre o servidor standalone (server/index.ts)
 * e os middlewares de desenvolvimento/preview do Vite (vite.config.ts).
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  buscarMensagens,
  agruparConversas,
  gerarCsvResumo,
  gerarCsvDetalhado,
  listarTodasConversas,
  buscarConversaPorId,
  gerarTodasConversas,
  testarConexao,
  type OpcoesTodasConversas,
  type OpcoesStreamConversas,
} from './banco.ts';
import {
  ehNavegador,
  executarDiagnostico,
  renderizarHtmlStatus,
} from './status.ts';
import {
  gerarPdfConversas,
  nomeArquivoSeguro,
  type ConversaPdf,
} from './pdf.ts';

class ErroValidacao extends Error {}

const SEPARADOR_CSV = ';';
const VALOR_DIRECAO_ENTRADA = 'Empresa → Contato';

function obterConfig() {
  return {
    databaseUrl: (process.env.DATABASE_URL || '').trim(),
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

function responderPdf(
  res: ServerResponse,
  buffer: Buffer,
  nomeArquivo: string,
  inline: boolean
): void {
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${nomeArquivo}"`);
  res.setHeader('Content-Length', String(buffer.length));
  res.end(buffer);
}

function nomePdfConversa(conversa: Pick<ConversaPdf, 'contato_nome' | 'conversa_id'>): string {
  const contato = nomeArquivoSeguro(conversa.contato_nome || 'contato') || 'contato';
  const idCurto = nomeArquivoSeguro(String(conversa.conversa_id)).slice(0, 8) || 'id';
  return `conversa_${contato}_${idCurto}.pdf`;
}

/** Lê e valida os filtros da query string para busca legada/CSV. */
function lerFiltros(url: URL, limite: number) {
  const filtroNome = (url.searchParams.get('filtro') ?? '').trim();
  const palavraChave = (url.searchParams.get('palavra') ?? '').trim() || null;
  const dataInicio = url.searchParams.get('inicio') || null;
  const dataFim = url.searchParams.get('fim') || null;
  if (!filtroNome && !palavraChave) throw new ErroValidacao('Informe o nome do contato ou uma palavra-chave.');
  if (dataInicio && dataFim && dataInicio > dataFim) throw new ErroValidacao('Data de início maior que a data de fim.');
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
  throw new ErroValidacao(`Data inválida: "${valor}". Use YYYY-MM-DD ou YYYY-MM-DD HH:MM:SS.`);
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
    throw new ErroValidacao(`Parâmetro "${nome}" deve ser um inteiro entre ${min} e ${max}.`);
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
  throw new ErroValidacao('Parâmetro "ordem" deve ser "asc" ou "desc".');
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
    throw new ErroValidacao('Data de início maior que a data de fim.');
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
    throw new ErroValidacao('Data de início maior que a data de fim.');
  }
  const limite = lerInteiro(url.searchParams.get('limite'), 0, 0, Number.MAX_SAFE_INTEGER, 'limite');
  return { incluirMensagens, ordem, status, dataInicio, dataFim, limite };
}

async function responderStreamTodas(
  res: ServerResponse,
  cfg: ReturnType<typeof obterConfig>,
  opcoes: OpcoesStreamConversas
): Promise<void> {
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');

  let encerrado = false;
  res.on('close', () => {
    encerrado = true;
  });

  const fonte = gerarTodasConversas(cfg.databaseUrl, opcoes);

  try {
    for await (const conversa of fonte) {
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
    await fonte.return?.(undefined);
    if (!res.destroyed && !res.writableEnded) {
      res.end();
    }
  }
}

function catalogoEndpoints() {
  return {
    ok: true,
    descricao: 'API de leitura de conversas no PostgreSQL.',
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
      {
        metodo: 'GET',
        rota: '/api/pdf',
        descricao: 'Exporta conversa específica (?conversaId=) ou grupo filtrado em PDF estilo chat.',
        parametros: ['conversaId', 'filtro', 'palavra', 'inicio', 'fim', 'inline'],
      },
      {
        metodo: 'GET',
        rota: '/api/conversas/:id/pdf',
        descricao: 'Exporta uma conversa específica em PDF estilo chat.',
        parametros: ['inline'],
      },
    ],
  };
}

async function processarRequisicaoApi(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  pathname: string,
  cfg: ReturnType<typeof obterConfig>
): Promise<void> {
  if (pathname === '/api') {
    if (ehNavegador(req, url)) {
      const relatorio = await executarDiagnostico({
        databaseUrl: cfg.databaseUrl,
        apiKeyConfigurada: Boolean(cfg.apiKey),
      });
      responderHtml(res, relatorio.ok ? 200 : 503, renderizarHtmlStatus(relatorio));
      return;
    }
    responderJson(res, 200, catalogoEndpoints());
    return;
  }

  if (pathname === '/api/status') {
    const relatorio = await executarDiagnostico({
      databaseUrl: cfg.databaseUrl,
      apiKeyConfigurada: Boolean(cfg.apiKey),
    });
    const status = relatorio.ok ? 200 : 503;
    if (ehNavegador(req, url)) {
      responderHtml(res, status, renderizarHtmlStatus(relatorio));
    } else {
      responderJson(res, status, relatorio);
    }
    return;
  }

  if (pathname === '/api/health') {
    const bancoDisponivel = cfg.databaseUrl ? await testarConexao(cfg.databaseUrl) : false;
    responderJson(res, 200, {
      ok: true,
      banco: 'postgres',
      bancoDisponivel,
    });
    return;
  }

  if (!autorizar(req, url, cfg.apiKey)) {
    responderJson(res, 401, { erro: 'Não autorizado. Informe API_KEY válida.' });
    return;
  }

  if (!cfg.databaseUrl) {
    responderJson(res, 503, { erro: 'Variável DATABASE_URL não configurada.' });
    return;
  }

  const buscarPorId = (id: string) => buscarConversaPorId(cfg.databaseUrl, id);
  const listarTodas = (opcoes: OpcoesTodasConversas) => listarTodasConversas(cfg.databaseUrl, opcoes);
  const consultarMensagens = (filtros: ReturnType<typeof lerFiltros>) =>
    buscarMensagens(cfg.databaseUrl, filtros);

  try {
    if (pathname === '/api/conversas/todas') {
      const opcoes = lerOpcoesTodas(url);
      const resultado = await listarTodas(opcoes);
      responderJson(res, 200, {
        valorEntrada: VALOR_DIRECAO_ENTRADA,
        ...resultado,
      });
      return;
    }

    if (pathname === '/api/conversas/todas/stream') {
      const opcoes = lerOpcoesStream(url);
      await responderStreamTodas(res, cfg, opcoes);
      return;
    }

    if (pathname === '/api/conversas') {
      const filtroNome = (url.searchParams.get('filtro') ?? '').trim();
      const palavraChave = (url.searchParams.get('palavra') ?? '').trim();

      if (!filtroNome && !palavraChave) {
        const opcoes = lerOpcoesTodas(url);
        const resultado = await listarTodas(opcoes);
        responderJson(res, 200, {
          valorEntrada: VALOR_DIRECAO_ENTRADA,
          ...resultado,
        });
        return;
      }

      const filtros = lerFiltros(url, cfg.limiteMensagens);
      const mensagens = await consultarMensagens(filtros);
      const conversas = agruparConversas(mensagens);
      responderJson(res, 200, {
        valorEntrada: VALOR_DIRECAO_ENTRADA,
        totalMensagens: mensagens.length,
        limiteAtingido: cfg.limiteMensagens > 0 && mensagens.length >= cfg.limiteMensagens,
        conversas,
      });
      return;
    }

    if (pathname.startsWith('/api/conversas/') && pathname.endsWith('/pdf')) {
      const segmento = pathname.slice('/api/conversas/'.length, -'/pdf'.length);
      if (!segmento || segmento.includes('/')) {
        responderJson(res, 404, { erro: 'Rota não encontrada. Consulte GET /api.' });
        return;
      }
      let id: string;
      try {
        id = decodeURIComponent(segmento);
      } catch {
        responderJson(res, 400, { erro: 'ID de conversa inválido.' });
        return;
      }
      const conversa = await buscarPorId(id);
      if (!conversa) {
        responderJson(res, 404, { erro: `Conversa "${id}" não encontrada.` });
        return;
      }
      const inline = lerBooleano(url.searchParams.get('inline'));
      const conversaPdf: ConversaPdf = {
        conversa_id: conversa.conversa_id,
        contato_nome: conversa.contato_nome,
        contato_telefone: conversa.contato_telefone,
        primeira_mensagem: conversa.mensagens?.[0]?.criado_em ?? conversa.criado_em ?? undefined,
        ultima_mensagem:
          conversa.mensagens?.[conversa.mensagens.length - 1]?.criado_em ??
          conversa.ultima_interacao_em ??
          undefined,
        total_mensagens: conversa.total_mensagens,
        mensagens: conversa.mensagens ?? [],
      };
      const buffer = await gerarPdfConversas([conversaPdf], { valorEntrada: VALOR_DIRECAO_ENTRADA });
      responderPdf(res, buffer, nomePdfConversa(conversaPdf), inline);
      return;
    }

    if (pathname.startsWith('/api/conversas/')) {
      const segmento = pathname.slice('/api/conversas/'.length);
      if (!segmento || segmento.includes('/')) {
        responderJson(res, 404, { erro: 'Rota não encontrada. Consulte GET /api.' });
        return;
      }
      let id: string;
      try {
        id = decodeURIComponent(segmento);
      } catch {
        responderJson(res, 400, { erro: 'ID de conversa inválido.' });
        return;
      }
      const conversa = await buscarPorId(id);
      if (!conversa) {
        responderJson(res, 404, { erro: `Conversa "${id}" não encontrada.` });
        return;
      }
      responderJson(res, 200, {
        valorEntrada: VALOR_DIRECAO_ENTRADA,
        conversa,
      });
      return;
    }

    if (pathname === '/api/csv') {
      const filtros = lerFiltros(url, cfg.limiteMensagens);
      const mensagens = await consultarMensagens(filtros);
      const conversas = agruparConversas(mensagens);
      const detalhado = url.searchParams.get('modo') === 'detalhado';
      const csv = detalhado
        ? gerarCsvDetalhado(conversas, SEPARADOR_CSV, VALOR_DIRECAO_ENTRADA)
        : gerarCsvResumo(conversas, SEPARADOR_CSV, VALOR_DIRECAO_ENTRADA);
      const nome = detalhado ? 'conversas_detalhado.csv' : 'conversas.csv';
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${nome}"`);
      res.end(csv);
      return;
    }

    if (pathname === '/api/pdf') {
      const inline = lerBooleano(url.searchParams.get('inline'));
      const conversaId = (url.searchParams.get('conversaId') ?? '').trim();

      if (conversaId) {
        const conversa = await buscarPorId(conversaId);
        if (!conversa) {
          responderJson(res, 404, { erro: `Conversa "${conversaId}" não encontrada.` });
          return;
        }
        const conversaPdf: ConversaPdf = {
          conversa_id: conversa.conversa_id,
          contato_nome: conversa.contato_nome,
          contato_telefone: conversa.contato_telefone,
          primeira_mensagem: conversa.mensagens?.[0]?.criado_em ?? conversa.criado_em ?? undefined,
          ultima_mensagem:
            conversa.mensagens?.[conversa.mensagens.length - 1]?.criado_em ??
            conversa.ultima_interacao_em ??
            undefined,
          total_mensagens: conversa.total_mensagens,
          mensagens: conversa.mensagens ?? [],
        };
        const buffer = await gerarPdfConversas([conversaPdf], { valorEntrada: VALOR_DIRECAO_ENTRADA });
        responderPdf(res, buffer, nomePdfConversa(conversaPdf), inline);
        return;
      }

      const filtros = lerFiltros(url, cfg.limiteMensagens);
      const mensagens = await consultarMensagens(filtros);
      const conversas = agruparConversas(mensagens);
      if (conversas.length === 0) {
        responderJson(res, 404, { erro: 'Nenhuma conversa encontrada para gerar PDF.' });
        return;
      }

      const partesSub: string[] = [];
      if (filtros.filtroNome) partesSub.push(`Contato: ${filtros.filtroNome}`);
      if (filtros.palavraChave) partesSub.push(`Palavra: ${filtros.palavraChave}`);
      if (filtros.dataInicio || filtros.dataFim) {
        partesSub.push(`Periodo: ${filtros.dataInicio ?? '...'} ate ${filtros.dataFim ?? '...'}`);
      }
      const slug = nomeArquivoSeguro(filtros.filtroNome || filtros.palavraChave || 'grupo');
      const nome = slug ? `conversas_${slug}.pdf` : 'conversas.pdf';

      const buffer = await gerarPdfConversas(conversas, {
        valorEntrada: VALOR_DIRECAO_ENTRADA,
        titulo: 'Conversas Exportadas',
        subtitulo: partesSub.join('  |  '),
      });
      responderPdf(res, buffer, nome, inline);
      return;
    }

    responderJson(res, 404, { erro: 'Rota não encontrada. Consulte GET /api.' });
  } catch (erro) {
    if (!res.headersSent) {
      const status = erro instanceof ErroValidacao ? 400 : 500;
      responderJson(res, status, { erro: (erro as Error).message });
    } else if (!res.destroyed) {
      res.destroy(erro as Error);
    }
  }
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

  void processarRequisicaoApi(req, res, url, pathname, cfg).catch((erro) => {
    if (!res.headersSent) {
      responderJson(res, 500, { erro: (erro as Error).message });
    } else if (!res.destroyed) {
      res.destroy(erro as Error);
    }
  });

  return true;
}

