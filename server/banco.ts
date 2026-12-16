/**
 * banco.ts
 *
 * Camada de acesso ao PostgreSQL (`pg.Pool`) e lógica compartilhada de agrupamento/CSV
 * entre o script CLI (exportar-conversas.ts), a API HTTP (server/api.ts) e o Vite.
 *
 * Consulta diretamente as tabelas `conversas` e `mensagens`, sem exigir views `vw_*`.
 */

import { Pool } from 'pg';
import type { ItemDiagnostico } from './status.ts';

// ============================================================================
// Tipos
// ============================================================================

/** Linha retornada pela consulta (mensagem + dados do contato). */
export type Mensagem = {
  conversa_id: number | string;
  criado_em: string;
  direcao: string | null;
  tipo: string | null;
  texto: string | null;
  contato_nome: string | null;
  contato_telefone: string | null;
};

/** Agrupamento das mensagens de uma conversa. */
export type Conversa = {
  conversa_id: number | string;
  contato_nome: string;
  contato_telefone: string;
  primeira_mensagem: string;
  ultima_mensagem: string;
  total_mensagens: number;
  mensagens: Mensagem[];
};

/** Filtros da consulta. */
export type Filtros = {
  filtroNome: string;
  /** Opcional: retorna conversas inteiras que contenham este termo em alguma mensagem. */
  palavraChave?: string | null;
  /** Opcional: sem data, não filtra por período. */
  dataInicio?: string | null;
  dataFim?: string | null;
  /** Limite de segurança de mensagens retornadas (0 = sem limite). */
  limite?: number;
};

/** Mensagem detalhada retornada nos endpoints de todas as conversas e detalhe por ID. */
export type MensagemDetalhe = {
  id: string;
  conversa_id: string;
  criado_em: string;
  direcao: string | null;
  tipo: string | null;
  texto: string | null;
  transcricao: string | null;
  status: string | null;
  origem: string | null;
};

/** Conversa completa do banco (com contagem e mensagens opcionais). */
export type ResumoConversa = {
  conversa_id: string;
  numero_contato: string | null;
  titulo: string | null;
  status: string | null;
  status_descricao: string | null;
  tipo: string | null;
  criado_em: string | null;
  atualizado_em: string | null;
  iniciado_em: string | null;
  encerrado_em: string | null;
  ultima_interacao_em: string | null;
  ultima_msg_texto: string | null;
  contato_nome: string;
  contato_telefone: string;
  agente_nome: string | null;
  departamento_nome: string | null;
  canal_nome: string | null;
  canal_plataforma: string | null;
  total_mensagens: number;
  mensagens?: MensagemDetalhe[];
};

/** Opções para listagem paginada de todas as conversas. */
export type OpcoesTodasConversas = {
  pagina?: number;
  porPagina?: number;
  incluirMensagens?: boolean;
  ordem?: 'asc' | 'desc';
  status?: string | null;
  dataInicio?: string | null;
  dataFim?: string | null;
};

/** Opções para streaming NDJSON de todas as conversas. */
export type OpcoesStreamConversas = {
  incluirMensagens?: boolean;
  ordem?: 'asc' | 'desc';
  status?: string | null;
  dataInicio?: string | null;
  dataFim?: string | null;
  limite?: number;
};

/** Resposta paginada da listagem de conversas. */
export type ResultadoPaginadoConversas = {
  pagina: number;
  porPagina: number;
  totalConversas: number;
  totalPaginas: number;
  temProxima: boolean;
  conversas: ResumoConversa[];
};

// ============================================================================
// Pool e datas PostgreSQL
// ============================================================================

const DESLOCAMENTO_BRT_MS = 3 * 3600 * 1000;
const pools = new Map<string, Pool>();

function usaSsl(databaseUrl: string): boolean {
  const envSsl = (process.env.DATABASE_SSL ?? '').trim().toLowerCase();
  if (envSsl === 'true' || envSsl === '1' || envSsl === 'sim') return true;
  if (envSsl === 'false' || envSsl === '0') return false;
  return /sslmode=(require|verify-ca|verify-full)/i.test(databaseUrl);
}

function obterPool(databaseUrl: string): Pool {
  let pool = pools.get(databaseUrl);
  if (!pool) {
    pool = new Pool({
      connectionString: databaseUrl,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      ...(usaSsl(databaseUrl) ? { ssl: { rejectUnauthorized: false } } : {}),
    });
    pools.set(databaseUrl, pool);
  }
  return pool;
}

/** Fecha todos os pools PostgreSQL abertos. */
export async function fecharPool(): Promise<void> {
  const lista = [...pools.values()];
  pools.clear();
  await Promise.all(lista.map((p) => p.end().catch(() => {})));
}

/** Retorna `host:porta/banco` sem expor usuário nem senha. */
export function resumoConexao(databaseUrl: string): string {
  try {
    const u = new URL(databaseUrl);
    const porta = u.port || '5432';
    const banco = u.pathname.replace(/^\/+/, '') || 'postgres';
    return `${u.hostname}:${porta}/${banco}`;
  } catch {
    return 'postgresql';
  }
}

function mascararErroPg(erro: unknown, databaseUrl: string): string {
  let msg = erro instanceof Error ? erro.message : String(erro);
  try {
    const u = new URL(databaseUrl);
    if (u.password) {
      msg = msg.split(u.password).join('***');
      msg = msg.split(decodeURIComponent(u.password)).join('***');
    }
  } catch {
    // URL inválida: mantém mensagem original
  }
  return msg;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Converte timestamp ISO UTC para `YYYY-MM-DD HH:MM:SS` em BRT (-03:00). */
export function isoParaBrt(valor: string | null | undefined): string | null {
  if (!valor) return null;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(valor)) return valor;
  const ms = Date.parse(valor);
  if (!Number.isFinite(ms)) return valor;
  const d = new Date(ms - DESLOCAMENTO_BRT_MS);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(
    d.getUTCHours()
  )}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}

/** Converte data BRT (`YYYY-MM-DD[ HH:MM[:SS]]`) para prefixo ISO UTC (`YYYY-MM-DDTHH:MM:SS`). */
export function brtParaUtcIso(valor: string | null | undefined, somarSegundo = false): string | null {
  if (!valor || !valor.trim()) return null;
  const limpo = valor.trim().replace('T', ' ');
  const normalizado = /^\d{4}-\d{2}-\d{2}$/.test(limpo)
    ? `${limpo} ${somarSegundo ? '23:59:59' : '00:00:00'}`
    : /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(limpo)
      ? `${limpo}:00`
      : limpo;

  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(normalizado);
  if (!m) return valor;

  const ms =
    Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])) +
    DESLOCAMENTO_BRT_MS +
    (somarSegundo ? 1000 : 0);

  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}T${pad2(
    d.getUTCHours()
  )}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}

function traduzirDirecao(direcao: string | null): string | null {
  if (direcao === 'FROM_HUB') return 'Empresa → Contato';
  if (direcao === 'TO_HUB') return 'Contato → Empresa';
  return direcao;
}

// ============================================================================
// Consultas PostgreSQL
// ============================================================================

type LinhaConversaPg = {
  conversa_id: string;
  numero_contato: string | null;
  titulo: string | null;
  status: string | null;
  status_descricao: string | null;
  tipo: string | null;
  criado_em: string | null;
  atualizado_em: string | null;
  iniciado_em: string | null;
  encerrado_em: string | null;
  ultima_interacao_em: string | null;
  ultima_msg_texto: string | null;
  contato_nome: string;
  contato_telefone: string;
  agente_nome: string | null;
  departamento_nome: string | null;
  canal_nome: string | null;
  canal_plataforma: string | null;
};

type LinhaMensagemPg = {
  id: string;
  conversa_id: string;
  criado_em: string | null;
  direcao: string | null;
  tipo: string | null;
  texto: string | null;
  transcricao: string | null;
  status: string | null;
  origem: string | null;
};

const COLUNAS_CONVERSA = `
  c.id AS conversa_id,
  c.numero AS numero_contato,
  c.titulo,
  c.status,
  c.status_descricao,
  c.tipo,
  c.criado_em,
  c.atualizado_em,
  c.iniciado_em,
  c.encerrado_em,
  c.ultima_interacao_em,
  c.ultima_msg_texto,
  COALESCE(c.contato_nome, '') AS contato_nome,
  COALESCE(c.contato_telefone, '') AS contato_telefone,
  c.agente_nome,
  c.departamento_nome,
  c.canal_nome,
  c.canal_plataforma
`;

const COLUNAS_MENSAGEM = `
  m.id,
  m.conversa_id,
  m.criado_em,
  m.direcao,
  m.tipo,
  m.texto,
  m.transcricao,
  m.status,
  m.origem
`;

function mapearConversaBase(row: LinhaConversaPg): Omit<ResumoConversa, 'total_mensagens' | 'mensagens'> {
  return {
    conversa_id: row.conversa_id,
    numero_contato: row.numero_contato,
    titulo: row.titulo,
    status: row.status,
    status_descricao: row.status_descricao,
    tipo: row.tipo,
    criado_em: isoParaBrt(row.criado_em),
    atualizado_em: isoParaBrt(row.atualizado_em),
    iniciado_em: isoParaBrt(row.iniciado_em),
    encerrado_em: isoParaBrt(row.encerrado_em),
    ultima_interacao_em: isoParaBrt(row.ultima_interacao_em),
    ultima_msg_texto: row.ultima_msg_texto,
    contato_nome: row.contato_nome ?? '',
    contato_telefone: row.contato_telefone ?? '',
    agente_nome: row.agente_nome,
    departamento_nome: row.departamento_nome,
    canal_nome: row.canal_nome,
    canal_plataforma: row.canal_plataforma,
  };
}

function mapearMensagemDetalhe(row: LinhaMensagemPg): MensagemDetalhe {
  return {
    id: row.id,
    conversa_id: row.conversa_id,
    criado_em: isoParaBrt(row.criado_em) ?? '',
    direcao: traduzirDirecao(row.direcao),
    tipo: row.tipo,
    texto: row.texto,
    transcricao: row.transcricao,
    status: row.status,
    origem: row.origem,
  };
}

function construirWhereConversas(opcoes: {
  status?: string | null;
  dataInicio?: string | null;
  dataFim?: string | null;
}): { whereSql: string; params: unknown[] } {
  const condicoes: string[] = [];
  const params: unknown[] = [];

  if (opcoes.status) {
    params.push(opcoes.status);
    condicoes.push(`c.status = $${params.length}`);
  }
  const inicioUtc = brtParaUtcIso(opcoes.dataInicio, false);
  if (inicioUtc) {
    params.push(inicioUtc);
    condicoes.push(`c.criado_em >= $${params.length}`);
  }
  const fimUtc = brtParaUtcIso(opcoes.dataFim, true);
  if (fimUtc) {
    params.push(fimUtc);
    condicoes.push(`c.criado_em < $${params.length}`);
  }

  return {
    whereSql: condicoes.length > 0 ? `WHERE ${condicoes.join(' AND ')}` : '',
    params,
  };
}

/** Testa se o PostgreSQL responde a `SELECT 1`. */
export async function testarConexao(databaseUrl: string): Promise<boolean> {
  if (!databaseUrl.trim()) return false;
  try {
    await obterPool(databaseUrl).query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

/** Busca mensagens filtradas no PostgreSQL, ordenadas por conversa e criado_em crescente. */
export async function buscarMensagens(databaseUrl: string, f: Filtros): Promise<Mensagem[]> {
  const pool = obterPool(databaseUrl);
  const condicoes: string[] = [];
  const params: unknown[] = [];

  if (f.filtroNome) {
    params.push(`%${f.filtroNome}%`);
    condicoes.push(`c.contato_nome ILIKE $${params.length}`);
  }
  if (f.palavraChave) {
    params.push(`%${f.palavraChave}%`);
    condicoes.push(
      `EXISTS (SELECT 1 FROM mensagens k WHERE k.conversa_id = m.conversa_id AND k.texto ILIKE $${params.length})`
    );
  }
  const inicioUtc = brtParaUtcIso(f.dataInicio, false);
  if (inicioUtc) {
    params.push(inicioUtc);
    condicoes.push(`m.criado_em >= $${params.length}`);
  }
  const fimUtc = brtParaUtcIso(f.dataFim, true);
  if (fimUtc) {
    params.push(fimUtc);
    condicoes.push(`m.criado_em < $${params.length}`);
  }

  const whereSql = condicoes.length > 0 ? `WHERE ${condicoes.join(' AND ')}` : '';
  let limitSql = '';
  if (f.limite && f.limite > 0) {
    params.push(Math.trunc(f.limite));
    limitSql = `LIMIT $${params.length}`;
  }

  const sql = `
    SELECT m.conversa_id,
           m.criado_em,
           m.direcao,
           m.tipo,
           m.texto,
           c.contato_nome,
           c.contato_telefone
      FROM mensagens m
      JOIN conversas c ON c.id = m.conversa_id
      ${whereSql}
     ORDER BY m.conversa_id, m.criado_em ASC
     ${limitSql}
  `;

  const res = await pool.query<{
    conversa_id: string;
    criado_em: string | null;
    direcao: string | null;
    tipo: string | null;
    texto: string | null;
    contato_nome: string | null;
    contato_telefone: string | null;
  }>(sql, params);

  return res.rows.map((r) => ({
    conversa_id: r.conversa_id,
    criado_em: isoParaBrt(r.criado_em) ?? '',
    direcao: traduzirDirecao(r.direcao),
    tipo: r.tipo,
    texto: r.texto,
    contato_nome: r.contato_nome,
    contato_telefone: r.contato_telefone,
  }));
}

async function anexarMensagensOuContagens(
  pool: Pool,
  linhas: LinhaConversaPg[],
  incluirMensagens: boolean
): Promise<ResumoConversa[]> {
  if (linhas.length === 0) return [];
  const ids = linhas.map((l) => l.conversa_id);

  if (incluirMensagens) {
    const resMsgs = await pool.query<LinhaMensagemPg>(
      `SELECT ${COLUNAS_MENSAGEM}
         FROM mensagens m
        WHERE m.conversa_id = ANY($1::text[])
        ORDER BY m.conversa_id, m.criado_em ASC`,
      [ids]
    );

    const porConversa = new Map<string, MensagemDetalhe[]>();
    for (const row of resMsgs.rows) {
      const msg = mapearMensagemDetalhe(row);
      let lista = porConversa.get(msg.conversa_id);
      if (!lista) {
        lista = [];
        porConversa.set(msg.conversa_id, lista);
      }
      lista.push(msg);
    }

    return linhas.map((l) => {
      const msgs = porConversa.get(l.conversa_id) ?? [];
      return {
        ...mapearConversaBase(l),
        total_mensagens: msgs.length,
        mensagens: msgs,
      };
    });
  }

  const resCont = await pool.query<{ conversa_id: string; total: number }>(
    `SELECT conversa_id, COUNT(*)::int AS total
       FROM mensagens
      WHERE conversa_id = ANY($1::text[])
      GROUP BY conversa_id`,
    [ids]
  );

  const mapaCont = new Map<string, number>();
  for (const row of resCont.rows) {
    mapaCont.set(row.conversa_id, row.total);
  }

  return linhas.map((l) => ({
    ...mapearConversaBase(l),
    total_mensagens: mapaCont.get(l.conversa_id) ?? 0,
  }));
}

/** Lista conversas do PostgreSQL de forma paginada. */
export async function listarTodasConversas(
  databaseUrl: string,
  opcoes: OpcoesTodasConversas = {}
): Promise<ResultadoPaginadoConversas> {
  const pool = obterPool(databaseUrl);
  const pagina = Math.max(1, Math.trunc(opcoes.pagina ?? 1));
  const porPagina = Math.min(500, Math.max(1, Math.trunc(opcoes.porPagina ?? 50)));
  const ordemSql = opcoes.ordem === 'asc' ? 'ASC' : 'DESC';
  const offset = (pagina - 1) * porPagina;
  const incluirMensagens = opcoes.incluirMensagens === true;

  const { whereSql, params } = construirWhereConversas(opcoes);

  const resTotal = await pool.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM conversas c ${whereSql}`,
    params
  );
  const totalConversas = resTotal.rows[0]?.total ?? 0;

  const paramsPagina = [...params, porPagina, offset];
  const resLinhas = await pool.query<LinhaConversaPg>(
    `SELECT ${COLUNAS_CONVERSA}
       FROM conversas c
       ${whereSql}
      ORDER BY c.criado_em ${ordemSql}, c.id ${ordemSql}
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    paramsPagina
  );

  const conversas = await anexarMensagensOuContagens(pool, resLinhas.rows, incluirMensagens);
  const totalPaginas = totalConversas === 0 ? 0 : Math.ceil(totalConversas / porPagina);

  return {
    pagina,
    porPagina,
    totalConversas,
    totalPaginas,
    temProxima: pagina < totalPaginas,
    conversas,
  };
}

/** Busca uma conversa específica pelo ID no PostgreSQL com todas as suas mensagens. */
export async function buscarConversaPorId(
  databaseUrl: string,
  conversaId: string
): Promise<ResumoConversa | null> {
  const pool = obterPool(databaseUrl);
  const resConv = await pool.query<LinhaConversaPg>(
    `SELECT ${COLUNAS_CONVERSA} FROM conversas c WHERE c.id = $1`,
    [conversaId]
  );
  const conv = resConv.rows[0];
  if (!conv) return null;

  const resMsgs = await pool.query<LinhaMensagemPg>(
    `SELECT ${COLUNAS_MENSAGEM}
       FROM mensagens m
      WHERE m.conversa_id = $1
      ORDER BY m.criado_em ASC`,
    [conversaId]
  );
  const mensagens = resMsgs.rows.map(mapearMensagemDetalhe);

  return {
    ...mapearConversaBase(conv),
    total_mensagens: mensagens.length,
    mensagens,
  };
}

/** Gera conversas em lotes via keyset pagination para streaming NDJSON sem carregar tudo na RAM. */
export async function* gerarTodasConversas(
  databaseUrl: string,
  opcoes: OpcoesStreamConversas = {}
): AsyncGenerator<ResumoConversa> {
  const pool = obterPool(databaseUrl);
  const asc = opcoes.ordem === 'asc';
  const ordemSql = asc ? 'ASC' : 'DESC';
  const opComp = asc ? '>' : '<';
  const incluirMensagens = opcoes.incluirMensagens === true;
  const limiteMax = opcoes.limite && opcoes.limite > 0 ? Math.trunc(opcoes.limite) : Infinity;

  const { whereSql, params } = construirWhereConversas(opcoes);
  let cursorCriado: string | null = null;
  let cursorId: string | null = null;
  let enviadas = 0;

  while (enviadas < limiteMax) {
    const tamanhoLote = Number.isFinite(limiteMax) ? Math.min(500, limiteMax - enviadas) : 500;
    const paramsLote = [...params];
    const filtrosLote: string[] = whereSql ? [whereSql.replace(/^WHERE\s+/i, '')] : [];

    if (cursorId !== null) {
      paramsLote.push(cursorCriado ?? '', cursorId);
      const p1 = paramsLote.length - 1;
      const p2 = paramsLote.length;
      filtrosLote.push(`(COALESCE(c.criado_em, ''), c.id) ${opComp} ($${p1}, $${p2})`);
    }

    paramsLote.push(tamanhoLote);
    const whereFinal = filtrosLote.length > 0 ? `WHERE ${filtrosLote.join(' AND ')}` : '';
    const resLote = await pool.query<LinhaConversaPg>(
      `SELECT ${COLUNAS_CONVERSA}
         FROM conversas c
         ${whereFinal}
        ORDER BY c.criado_em ${ordemSql}, c.id ${ordemSql}
        LIMIT $${paramsLote.length}`,
      paramsLote
    );

    if (resLote.rows.length === 0) break;

    const itens = await anexarMensagensOuContagens(pool, resLote.rows, incluirMensagens);
    for (const item of itens) {
      yield item;
      enviadas++;
    }

    const ultima = resLote.rows[resLote.rows.length - 1];
    cursorCriado = ultima.criado_em ?? '';
    cursorId = ultima.conversa_id;

    if (resLote.rows.length < tamanhoLote) break;
  }
}

/** Diagnóstico rápido das tabelas PostgreSQL para a página `/api` e `/api/status`. */
export async function diagnosticarBanco(databaseUrl: string): Promise<ItemDiagnostico[]> {
  const itens: ItemDiagnostico[] = [];
  const destinoSeguro = resumoConexao(databaseUrl);
  const pool = obterPool(databaseUrl);

  itens.push({
    nome: 'Banco PostgreSQL configurado',
    rota: 'DATABASE_URL',
    status: 'ok',
    detalhe: `Destino configurado: ${destinoSeguro}`,
  });

  try {
    const t0 = Date.now();
    await pool.query('SELECT 1');
    itens.push({
      nome: 'Conexão PostgreSQL',
      rota: 'SELECT 1',
      status: 'ok',
      detalhe: `Conectado em ${destinoSeguro}`,
      tempoMs: Date.now() - t0,
    });
  } catch (erro) {
    const detalhe = mascararErroPg(erro, databaseUrl);
    itens.push({
      nome: 'Conexão PostgreSQL',
      rota: 'SELECT 1',
      status: 'erro',
      detalhe,
    });
    const pendentes: Array<[string, string]> = [
      ['Todas as conversas', 'GET /api/conversas/todas'],
      ['Detalhe de conversa e mensagens', 'GET /api/conversas/:id'],
      ['Streaming NDJSON', 'GET /api/conversas/todas/stream'],
      ['Busca filtrada, CSV e PDF', 'GET /api/conversas | GET /api/csv | GET /api/pdf'],
    ];
    for (const [nome, rota] of pendentes) {
      itens.push({ nome, rota, status: 'erro', detalhe: 'Indisponível porque falhou a conexão PostgreSQL' });
    }
    return itens;
  }

  let exemploId: string | null = null;
  try {
    const t1 = Date.now();
    const resCount = await pool.query<{ total: number }>('SELECT COUNT(*)::int AS total FROM conversas');
    const resFirst = await pool.query<{ id: string }>(
      'SELECT id FROM conversas ORDER BY criado_em DESC LIMIT 1'
    );
    const total = resCount.rows[0]?.total ?? 0;
    exemploId = resFirst.rows[0]?.id ?? null;
    itens.push({
      nome: 'Todas as conversas',
      rota: 'GET /api/conversas/todas',
      status: 'ok',
      detalhe: `${total.toLocaleString('pt-BR')} conversas disponíveis`,
      tempoMs: Date.now() - t1,
    });
  } catch (erro) {
    itens.push({
      nome: 'Todas as conversas',
      rota: 'GET /api/conversas/todas',
      status: 'erro',
      detalhe: mascararErroPg(erro, databaseUrl),
    });
  }

  try {
    const t2 = Date.now();
    if (exemploId) {
      await pool.query('SELECT COUNT(*)::int AS total FROM mensagens WHERE conversa_id = $1', [exemploId]);
    } else {
      await pool.query('SELECT 1 FROM mensagens LIMIT 1');
    }
    itens.push({
      nome: 'Detalhe de conversa e mensagens',
      rota: 'GET /api/conversas/:id',
      status: 'ok',
      detalhe: 'Leitura de mensagens por conversa funcionando',
      tempoMs: Date.now() - t2,
    });
  } catch (erro) {
    itens.push({
      nome: 'Detalhe de conversa e mensagens',
      rota: 'GET /api/conversas/:id',
      status: 'erro',
      detalhe: mascararErroPg(erro, databaseUrl),
    });
  }

  try {
    const t3 = Date.now();
    await pool.query('SELECT id FROM conversas ORDER BY criado_em DESC LIMIT 1');
    itens.push({
      nome: 'Streaming NDJSON',
      rota: 'GET /api/conversas/todas/stream',
      status: 'ok',
      detalhe: 'Streaming de conversas operacional',
      tempoMs: Date.now() - t3,
    });
  } catch (erro) {
    itens.push({
      nome: 'Streaming NDJSON',
      rota: 'GET /api/conversas/todas/stream',
      status: 'erro',
      detalhe: mascararErroPg(erro, databaseUrl),
    });
  }

  try {
    const t4 = Date.now();
    await pool.query(
      'SELECT m.id FROM mensagens m JOIN conversas c ON c.id = m.conversa_id LIMIT 1'
    );
    itens.push({
      nome: 'Busca filtrada, CSV e PDF',
      rota: 'GET /api/conversas | GET /api/csv | GET /api/pdf',
      status: 'ok',
      detalhe: 'Tabelas de busca e exportação CSV/PDF disponíveis',
      tempoMs: Date.now() - t4,
    });
  } catch (erro) {
    itens.push({
      nome: 'Busca filtrada, CSV e PDF',
      rota: 'GET /api/conversas | GET /api/csv | GET /api/pdf',
      status: 'erro',
      detalhe: mascararErroPg(erro, databaseUrl),
    });
  }

  return itens;
}

// ============================================================================
// Agrupamento e CSV
// ============================================================================

/** Agrupa mensagens por conversa_id usando Map (preserva ordem de inserção). */
export function agruparConversas(mensagens: Mensagem[]): Conversa[] {
  const mapa = new Map<number | string, Conversa>();
  for (const m of mensagens) {
    let conv = mapa.get(m.conversa_id);
    if (!conv) {
      conv = {
        conversa_id: m.conversa_id,
        contato_nome: m.contato_nome ?? '',
        contato_telefone: m.contato_telefone ?? '',
        primeira_mensagem: m.criado_em,
        ultima_mensagem: m.criado_em,
        total_mensagens: 0,
        mensagens: [],
      };
      mapa.set(m.conversa_id, conv);
    }
    conv.mensagens.push(m);
  }
  for (const conv of mapa.values()) {
    // Garante ordem crescente por criado_em dentro da conversa
    conv.mensagens.sort((a, b) => a.criado_em.localeCompare(b.criado_em));
    conv.primeira_mensagem = conv.mensagens[0].criado_em;
    conv.ultima_mensagem = conv.mensagens[conv.mensagens.length - 1].criado_em;
    conv.total_mensagens = conv.mensagens.length;
  }
  return [...mapa.values()];
}

/** Retorna DE e PARA conforme a direção da mensagem. */
export function deParaPorDirecao(
  direcao: string | null,
  contato: string,
  valorEntrada: string
): { de: string; para: string } {
  return direcao === valorEntrada
    ? { de: contato, para: 'Nós' }
    : { de: 'Nós', para: contato };
}

/** Escapa valor para CSV: aspas duplicadas e envolve em aspas se necessário. */
export function escaparCsv(valor: unknown, separador: string): string {
  const texto = valor === null || valor === undefined ? '' : String(valor);
  const precisaAspas =
    texto.includes('"') ||
    texto.includes(separador) ||
    texto.includes('\n') ||
    texto.includes('\r');
  const escapado = texto.replace(/"/g, '""');
  return precisaAspas ? `"${escapado}"` : escapado;
}

/** Junta linhas em CSV com BOM UTF-8 e \r\n entre registros. */
function montarCsv(linhas: unknown[][], separador: string): string {
  return (
    '\uFEFF' +
    linhas.map((l) => l.map((v) => escaparCsv(v, separador)).join(separador)).join('\r\n') +
    '\r\n'
  );
}

/** CSV resumido: uma linha por conversa, mensagens concatenadas. */
export function gerarCsvResumo(conversas: Conversa[], separador: string, valorEntrada: string): string {
  const linhas: unknown[][] = [
    ['conversa_id', 'contato_nome', 'contato_telefone', 'primeira_mensagem',
     'ultima_mensagem', 'total_mensagens', 'conversa'],
  ];
  for (const c of conversas) {
    const texto = c.mensagens
      .map((m) => {
        const { de, para } = deParaPorDirecao(m.direcao, c.contato_nome, valorEntrada);
        return `[${m.criado_em}] ${de} -> ${para} (${m.tipo ?? ''}): ${m.texto ?? ''}`;
      })
      .join('\n');
    linhas.push([c.conversa_id, c.contato_nome, c.contato_telefone,
      c.primeira_mensagem, c.ultima_mensagem, c.total_mensagens, texto]);
  }
  return montarCsv(linhas, separador);
}

/** CSV detalhado: uma linha por mensagem. */
export function gerarCsvDetalhado(conversas: Conversa[], separador: string, valorEntrada: string): string {
  const linhas: unknown[][] = [
    ['conversa_id', 'contato_nome', 'contato_telefone', 'data_hora', 'de', 'para', 'tipo', 'mensagem'],
  ];
  for (const c of conversas) {
    for (const m of c.mensagens) {
      const { de, para } = deParaPorDirecao(m.direcao, c.contato_nome, valorEntrada);
      linhas.push([c.conversa_id, c.contato_nome, c.contato_telefone,
        m.criado_em, de, para, m.tipo ?? '', m.texto ?? '']);
    }
  }
  return montarCsv(linhas, separador);
}
