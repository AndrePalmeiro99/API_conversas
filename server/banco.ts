/**
 * banco.ts
 *
 * Lógica compartilhada entre o script CLI (exportar-conversas.ts) e o
 * servidor de desenvolvimento do Vite (vite.config.ts).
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
