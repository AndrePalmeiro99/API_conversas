/**
 * exportar-conversas.ts
 *
 * Lê o banco PostgreSQL (`DATABASE_URL`) e exporta as conversas de um contato
 * para CSV: uma linha por conversa (mensagens concatenadas) e, opcionalmente,
 * um CSV detalhado com uma linha por mensagem.
 *
 * A lógica de consulta/CSV fica em ./server/banco.ts (compartilhada com a API HTTP e o site Vite).
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  buscarMensagens,
  agruparConversas,
  gerarCsvResumo,
  gerarCsvDetalhado,
  fecharPool,
} from './server/banco.ts';

if (fs.existsSync('.env')) {
  process.loadEnvFile?.('.env');
}

// ============================================================================
// Parâmetros configuráveis
// ============================================================================
const DATABASE_URL = (process.env.DATABASE_URL || '').trim();
const CAMINHO_SAIDA = './conversas.csv';
const FILTRO_NOME = 'coutbecck';            // busca com ILIKE %valor%
const DATA_INICIO = '2026-07-24 00:00:00';
const DATA_FIM = '2026-07-24 23:59:59';
const SEPARADOR_CSV = ';';                  // padrão Excel pt-BR
const VALOR_DIRECAO_ENTRADA = 'Empresa → Contato';
const GERAR_DETALHADO = true;               // gera também o CSV com uma linha por mensagem

/** Gera o caminho do CSV detalhado: conversas.csv -> conversas_detalhado.csv */
function caminhoDetalhado(caminho: string): string {
  const ext = path.extname(caminho);
  const base = ext ? caminho.slice(0, -ext.length) : caminho;
  return `${base}_detalhado.csv`;
}

/** Grava arquivo; converte falha em erro legível. */
function gravar(caminho: string, conteudo: string): void {
  try {
    fs.writeFileSync(caminho, conteudo, { encoding: 'utf8' });
  } catch (erro) {
    throw new Error(`Falha ao gravar "${caminho}": ${(erro as Error).message}`);
  }
}

async function main(): Promise<void> {
  if (!DATABASE_URL) {
    throw new Error('Defina DATABASE_URL no .env ou no ambiente para exportar do PostgreSQL.');
  }

  try {
    // 1. Consulta no PostgreSQL
    const mensagens = await buscarMensagens(DATABASE_URL, {
      filtroNome: FILTRO_NOME,
      dataInicio: DATA_INICIO,
      dataFim: DATA_FIM,
    });

    // 2. Sem resultados: avisa e não gera arquivo
    if (mensagens.length === 0) {
      console.warn(
        `Nenhuma mensagem encontrada para "${FILTRO_NOME}" entre ${DATA_INICIO} e ${DATA_FIM}. Nenhum arquivo gerado.`
      );
      return;
    }

    // 3. Agrupa por conversa e grava os CSVs
    const conversas = agruparConversas(mensagens);
    const arquivos: string[] = [];

    gravar(CAMINHO_SAIDA, gerarCsvResumo(conversas, SEPARADOR_CSV, VALOR_DIRECAO_ENTRADA));
    arquivos.push(path.resolve(CAMINHO_SAIDA));

    if (GERAR_DETALHADO) {
      const det = caminhoDetalhado(CAMINHO_SAIDA);
      gravar(det, gerarCsvDetalhado(conversas, SEPARADOR_CSV, VALOR_DIRECAO_ENTRADA));
      arquivos.push(path.resolve(det));
    }

    // 4. Resumo final
    console.log(`Conversas: ${conversas.length}`);
    console.log(`Mensagens: ${mensagens.length}`);
    console.log('Arquivos gerados:');
    for (const a of arquivos) console.log(`  - ${a}`);
  } finally {
    await fecharPool();
  }
}

main().catch((erro) => {
  console.error(`Erro: ${(erro as Error).message}`);
  process.exit(1);
});
