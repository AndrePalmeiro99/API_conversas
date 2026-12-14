/**
 * banco.ts
 *
 * Lógica compartilhada entre o script CLI (exportar-conversas.ts), a
 * API HTTP (server/api.ts) e o servidor de desenvolvimento do Vite (vite.config.ts).
 *
 * Usa o módulo nativo `node:sqlite` (Node >= 22.13), sem dependências
 * compiladas — evita o erro de build do better-sqlite3 no Node 24.
 */

import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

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

/** Conversa completa do backup (com contagem e mensagens opcionais). */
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
// Banco
// ============================================================================

/** Abre o banco em modo somente leitura. Lança erro se não existir. */
export function abrirBanco(caminho: string): DatabaseSync {
  if (!fs.existsSync(caminho)) {
    throw new Error(`Banco não encontrado em "${path.resolve(caminho)}".`);
  }
  return new DatabaseSync(caminho, { readOnly: true });
}

/** Busca mensagens filtradas, ordenadas por conversa e criado_em crescente. */
export function buscarMensagens(caminhoBanco: string, f: Filtros): Mensagem[] {
  const db = abrirBanco(caminhoBanco);
  try {
    // Parâmetros nomeados: nada é interpolado na string SQL
    const sql = `
      SELECT m.conversa_id,
             m.criado_em,
             m.direcao,
             m.tipo,
             m.texto,
             c.contato_nome,
             c.contato_telefone
        FROM vw_mensagens m
        JOIN vw_conversas c ON c.id = m.conversa_id
       WHERE c.contato_nome LIKE '%' || @filtro || '%'
         AND (@palavra IS NULL OR m.conversa_id IN (
               SELECT k.conversa_id FROM vw_mensagens k
                WHERE k.texto LIKE '%' || @palavra || '%'))
         AND (@inicio IS NULL OR m.criado_em >= @inicio)
         AND (@fim IS NULL OR m.criado_em <= @fim)
       ORDER BY m.conversa_id, m.criado_em ASC
       LIMIT @limite
    `;
    return db.prepare(sql).all({
      filtro: f.filtroNome,
      palavra: f.palavraChave || null,
      inicio: f.dataInicio || null,
      fim: f.dataFim || null,
      limite: f.limite && f.limite > 0 ? f.limite : -1, // -1 = sem limite no SQLite
    }) as unknown as Mensagem[];
  } finally {
    db.close();
  }
}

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

const COLUNAS_CONVERSA = `
  c.id AS conversa_id,
  c.numero AS numero_contato,
  c.titulo,
  c.status,
  c.status_descricao,
  c.tipo,
  datetime(c.criado_em, '-3 hours') AS criado_em,
  datetime(c.atualizado_em, '-3 hours') AS atualizado_em,
  datetime(c.iniciado_em, '-3 hours') AS iniciado_em,
  datetime(c.encerrado_em, '-3 hours') AS encerrado_em,
  datetime(c.ultima_interacao_em, '-3 hours') AS ultima_interacao_em,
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
  datetime(m.criado_em, '-3 hours') AS criado_em,
  CASE m.direcao
    WHEN 'FROM_HUB' THEN 'Empresa → Contato'
    WHEN 'TO_HUB'   THEN 'Contato → Empresa'
    ELSE m.direcao
  END AS direcao,
  m.tipo,
  m.texto,
  m.transcricao,
  m.status,
  m.origem
`;

const WHERE_CONVERSAS = `
  WHERE (@status IS NULL OR c.status = @status)
    AND (@inicio IS NULL OR c.criado_em >= replace(datetime(@inicio, '+3 hours'), ' ', 'T'))
    AND (@fim IS NULL OR c.criado_em < replace(datetime(@fim, '+3 hours', '+1 second'), ' ', 'T'))
`;

function filtrosConversasParams(opcoes: {
  status?: string | null;
  dataInicio?: string | null;
  dataFim?: string | null;
}) {
  return {
    status: opcoes.status || null,
    inicio: opcoes.dataInicio || null,
    fim: opcoes.dataFim || null,
  };
}

/** Lista conversas do backup de forma paginada, usando índices da tabela `conversas`. */
export function listarTodasConversas(
  caminhoBanco: string,
  opcoes: OpcoesTodasConversas = {}
): ResultadoPaginadoConversas {
  const pagina = Math.max(1, Math.trunc(opcoes.pagina ?? 1));
  const porPagina = Math.min(500, Math.max(1, Math.trunc(opcoes.porPagina ?? 50)));
  const ordemSql = opcoes.ordem === 'asc' ? 'ASC' : 'DESC';
  const offset = (pagina - 1) * porPagina;
  const incluirMensagens = opcoes.incluirMensagens === true;
  const paramsFiltro = filtrosConversasParams(opcoes);

  const db = abrirBanco(caminhoBanco);
  try {
    const { total } = db
      .prepare(`SELECT COUNT(*) AS total FROM conversas c ${WHERE_CONVERSAS}`)
      .get(paramsFiltro) as unknown as { total: number };

    const linhas = db
      .prepare(
        `SELECT ${COLUNAS_CONVERSA}
           FROM conversas c
           ${WHERE_CONVERSAS}
           ORDER BY c.criado_em ${ordemSql}, c.id ${ordemSql}
           LIMIT @porPagina OFFSET @offset`
      )
      .all({ ...paramsFiltro, porPagina, offset }) as unknown as Omit<ResumoConversa, 'total_mensagens' | 'mensagens'>[];

    let conversas: ResumoConversa[] = [];

    if (linhas.length > 0) {
      const ids = linhas.map((c) => c.conversa_id);
      const placeholders = ids.map(() => '?').join(',');

      if (incluirMensagens) {
        const mensagens = db
          .prepare(
            `SELECT ${COLUNAS_MENSAGEM}
               FROM mensagens m
              WHERE m.conversa_id IN (${placeholders})
              ORDER BY m.conversa_id, m.criado_em ASC`
          )
          .all(...ids) as unknown as MensagemDetalhe[];

        const porConversa = new Map<string, MensagemDetalhe[]>();
        for (const msg of mensagens) {
          let lista = porConversa.get(msg.conversa_id);
          if (!lista) {
            lista = [];
            porConversa.set(msg.conversa_id, lista);
          }
          lista.push(msg);
        }

        conversas = linhas.map((c) => {
          const msgs = porConversa.get(c.conversa_id) ?? [];
          return {
            ...c,
            total_mensagens: msgs.length,
            mensagens: msgs,
          };
        });
      } else {
        const contagens = db
          .prepare(
            `SELECT conversa_id, COUNT(*) AS total
               FROM mensagens
              WHERE conversa_id IN (${placeholders})
              GROUP BY conversa_id`
          )
          .all(...ids) as unknown as { conversa_id: string; total: number }[];

        const mapaContagem = new Map<string, number>();
        for (const row of contagens) {
          mapaContagem.set(row.conversa_id, row.total);
        }

        conversas = linhas.map((c) => ({
          ...c,
          total_mensagens: mapaContagem.get(c.conversa_id) ?? 0,
        }));
      }
    }

    const totalPaginas = total === 0 ? 0 : Math.ceil(total / porPagina);
    return {
      pagina,
      porPagina,
      totalConversas: total,
      totalPaginas,
      temProxima: pagina < totalPaginas,
      conversas,
    };
  } finally {
    db.close();
  }
}

/** Busca uma única conversa pelo ID com todas as suas mensagens em ordem cronológica. */
export function buscarConversaPorId(caminhoBanco: string, conversaId: string): ResumoConversa | null {
  const db = abrirBanco(caminhoBanco);
  try {
    const conversa = db
      .prepare(`SELECT ${COLUNAS_CONVERSA} FROM conversas c WHERE c.id = @id`)
      .get({ id: conversaId }) as unknown as Omit<ResumoConversa, 'total_mensagens' | 'mensagens'> | undefined;

    if (!conversa) return null;

    const mensagens = db
      .prepare(
        `SELECT ${COLUNAS_MENSAGEM}
           FROM mensagens m
          WHERE m.conversa_id = @id
          ORDER BY m.criado_em ASC`
      )
      .all({ id: conversaId }) as unknown as MensagemDetalhe[];

    return {
      ...conversa,
      total_mensagens: mensagens.length,
      mensagens,
    };
  } finally {
    db.close();
  }
}

/** Gera todas as conversas do backup sob demanda para streaming NDJSON sem carregar tudo na RAM. */
export function* gerarTodasConversas(
  caminhoBanco: string,
  opcoes: OpcoesStreamConversas = {}
): Generator<ResumoConversa> {
  const ordemSql = opcoes.ordem === 'asc' ? 'ASC' : 'DESC';
  const incluirMensagens = opcoes.incluirMensagens === true;
  const limite = opcoes.limite && opcoes.limite > 0 ? Math.trunc(opcoes.limite) : -1;
  const paramsFiltro = filtrosConversasParams(opcoes);

  const db = abrirBanco(caminhoBanco);
  try {
    const stmtConv = db.prepare(
      `SELECT ${COLUNAS_CONVERSA}
         FROM conversas c
         ${WHERE_CONVERSAS}
         ORDER BY c.criado_em ${ordemSql}, c.id ${ordemSql}
         LIMIT @limite`
    );

    const stmtMsgs = incluirMensagens
      ? db.prepare(
          `SELECT ${COLUNAS_MENSAGEM}
             FROM mensagens m
            WHERE m.conversa_id = ?
            ORDER BY m.criado_em ASC`
        )
      : null;

    const stmtCount = !incluirMensagens
      ? db.prepare('SELECT COUNT(*) AS total FROM mensagens WHERE conversa_id = ?')
      : null;

    for (const row of stmtConv.iterate({ ...paramsFiltro, limite }) as IterableIterator<
      Omit<ResumoConversa, 'total_mensagens' | 'mensagens'>
    >) {
      if (stmtMsgs) {
        const mensagens = stmtMsgs.all(row.conversa_id) as unknown as MensagemDetalhe[];
        yield {
          ...row,
          total_mensagens: mensagens.length,
          mensagens,
        };
      } else {
        const res = stmtCount!.get(row.conversa_id) as unknown as { total: number } | undefined;
        yield {
          ...row,
          total_mensagens: res?.total ?? 0,
        };
      }
    }
  } finally {
    db.close();
  }
}

// ============================================================================
// CSV
// ============================================================================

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
