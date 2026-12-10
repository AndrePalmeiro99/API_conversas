/**
 * status.ts
 *
 * Diagnóstico rápido dos recursos da API e página HTML simples para leitura no navegador.
 */

import type { IncomingMessage } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { abrirBanco } from './banco.ts';

export type NivelStatus = 'ok' | 'erro' | 'alerta';

export type ItemDiagnostico = {
  nome: string;
  rota: string;
  status: NivelStatus;
  detalhe: string;
  tempoMs?: number;
};

export type RelatorioStatus = {
  ok: boolean;
  statusGeral: 'ok' | 'erro';
  verificadoEm: string;
  resumo: {
    total: number;
    ok: number;
    erro: number;
    alerta: number;
  };
  itens: ItemDiagnostico[];
};

/** Detecta se a requisição espera uma página HTML (navegador) ou JSON (código externo). */
export function ehNavegador(req: IncomingMessage, url: URL): boolean {
  const formato = url.searchParams.get('formato')?.trim().toLowerCase();
  if (formato === 'json') return false;
  if (formato === 'html') return true;
  const accept = (req.headers.accept ?? '').toLowerCase();
  return accept.includes('text/html');
}

function formatarTamanho(bytes: number): string {
  const gb = bytes / (1024 ** 3);
  if (gb >= 1) return `${gb.toFixed(2).replace('.', ',')} GB`;
  const mb = bytes / (1024 ** 2);
  return `${mb.toFixed(1).replace('.', ',')} MB`;
}

function escaparHtml(texto: string): string {
  return texto.replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[c]!);
}

function adicionarDependentesErro(itens: ItemDiagnostico[], motivo: string): void {
  const rotas: Array<[string, string]> = [
    ['Todas as conversas', 'GET /api/conversas/todas'],
    ['Detalhe de conversa e mensagens', 'GET /api/conversas/:id'],
    ['Streaming NDJSON', 'GET /api/conversas/todas/stream'],
    ['Busca filtrada e CSV', 'GET /api/conversas | GET /api/csv'],
  ];
  for (const [nome, rota] of rotas) {
    itens.push({ nome, rota, status: 'erro', detalhe: motivo });
  }
}

/** Executa verificações rápidas de saúde e disponibilidade dos endpoints da API. */
export function executarDiagnostico(opcoes: {
  caminhoBanco: string;
  apiKeyConfigurada: boolean;
}): RelatorioStatus {
  const itens: ItemDiagnostico[] = [];

  itens.push({
    nome: 'Servidor HTTP',
    rota: 'GET /api/health',
    status: 'ok',
    detalhe: 'API online e respondendo requisições',
  });

  itens.push(
    opcoes.apiKeyConfigurada
      ? {
          nome: 'Autenticação',
          rota: 'API_KEY',
          status: 'ok',
          detalhe: 'Protegida por API_KEY (header X-API-Key ou Authorization: Bearer)',
        }
      : {
          nome: 'Autenticação',
          rota: 'API_KEY',
          status: 'alerta',
          detalhe: 'Sem API_KEY definida (acesso aberto)',
        }
  );

  const nomeArquivo = path.basename(opcoes.caminhoBanco) || opcoes.caminhoBanco;
  if (!fs.existsSync(opcoes.caminhoBanco)) {
    itens.push({
      nome: 'Arquivo do banco SQLite',
      rota: 'CAMINHO_BANCO',
      status: 'erro',
      detalhe: `Arquivo "${nomeArquivo}" não encontrado no caminho configurado`,
    });
    itens.push({
      nome: 'Conexão SQLite (somente leitura)',
      rota: 'SELECT 1',
      status: 'erro',
      detalhe: 'Indisponível porque o banco não foi encontrado',
    });
    adicionarDependentesErro(itens, 'Indisponível porque o banco não foi encontrado');
  } else {
    let detalheArquivo = `Arquivo "${nomeArquivo}" encontrado`;
    try {
      const stats = fs.statSync(opcoes.caminhoBanco);
      detalheArquivo = `Arquivo "${nomeArquivo}" disponível (${formatarTamanho(stats.size)})`;
    } catch {
      // Mantém descrição básica se statSync falhar.
    }
    itens.push({
      nome: 'Arquivo do banco SQLite',
      rota: 'CAMINHO_BANCO',
      status: 'ok',
      detalhe: detalheArquivo,
    });

    let db: DatabaseSync | null = null;
    try {
      const t0 = Date.now();
      db = abrirBanco(opcoes.caminhoBanco);
      db.prepare('SELECT 1').get();
      itens.push({
        nome: 'Conexão SQLite (somente leitura)',
        rota: 'SELECT 1',
        status: 'ok',
        detalhe: 'Banco aberto com sucesso em modo somente leitura',
        tempoMs: Date.now() - t0,
      });

      let exemploId: string | null = null;
      try {
        const t1 = Date.now();
        const { total } = db.prepare('SELECT COUNT(*) AS total FROM conversas').get() as unknown as {
          total: number;
        };
        const primeira = db
          .prepare('SELECT id FROM conversas ORDER BY criado_em DESC LIMIT 1')
          .get() as unknown as { id: string } | undefined;
        exemploId = primeira?.id ?? null;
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
          detalhe: (erro as Error).message,
        });
      }

      try {
        const t2 = Date.now();
        if (exemploId) {
          db.prepare('SELECT COUNT(*) AS total FROM mensagens WHERE conversa_id = ?').get(exemploId);
        } else {
          db.prepare('SELECT 1 FROM mensagens LIMIT 1').get();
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
          detalhe: (erro as Error).message,
        });
      }

      try {
        const t3 = Date.now();
        const stmt = db.prepare('SELECT id FROM conversas ORDER BY criado_em DESC LIMIT 1');
        for (const _ of stmt.iterate()) {
          break;
        }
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
          detalhe: (erro as Error).message,
        });
      }

      try {
        const t4 = Date.now();
        db.prepare('SELECT 1 FROM vw_conversas LIMIT 1').get();
        db.prepare('SELECT 1 FROM vw_mensagens LIMIT 1').get();
        itens.push({
          nome: 'Busca filtrada e CSV',
          rota: 'GET /api/conversas | GET /api/csv',
          status: 'ok',
          detalhe: 'Views de filtro e exportação CSV disponíveis',
          tempoMs: Date.now() - t4,
        });
      } catch (erro) {
        itens.push({
          nome: 'Busca filtrada e CSV',
          rota: 'GET /api/conversas | GET /api/csv',
          status: 'erro',
          detalhe: (erro as Error).message,
        });
      }
    } catch (erro) {
      itens.push({
        nome: 'Conexão SQLite (somente leitura)',
        rota: 'SELECT 1',
        status: 'erro',
        detalhe: (erro as Error).message,
      });
      adicionarDependentesErro(itens, 'Falha ao abrir o banco SQLite');
    } finally {
      db?.close();
    }
  }

  let okCount = 0;
  let erroCount = 0;
  let alertaCount = 0;
  for (const item of itens) {
    if (item.status === 'ok') okCount++;
    else if (item.status === 'erro') erroCount++;
    else alertaCount++;
  }

  const ok = erroCount === 0;
  return {
    ok,
    statusGeral: ok ? 'ok' : 'erro',
    verificadoEm: new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }),
    resumo: {
      total: itens.length,
      ok: okCount,
      erro: erroCount,
      alerta: alertaCount,
    },
    itens,
  };
}

/** Gera HTML simples e legível com o resultado das verificações. */
export function renderizarHtmlStatus(relatorio: RelatorioStatus): string {
  const rotuloBadge: Record<NivelStatus, string> = {
    ok: 'OK',
    erro: 'ERRO',
    alerta: 'ALERTA',
  };

  const cards = relatorio.itens
    .map((item) => {
      const tempo = item.tempoMs !== undefined ? `<span class="tempo">${item.tempoMs} ms</span>` : '';
      return `
        <li class="item ${item.status}">
          <span class="badge ${item.status}">${rotuloBadge[item.status]}</span>
          <div class="info">
            <div class="linha-topo">
              <strong>${escaparHtml(item.nome)}</strong>
              <code>${escaparHtml(item.rota)}</code>
              ${tempo}
            </div>
            <p>${escaparHtml(item.detalhe)}</p>
          </div>
        </li>`;
    })
    .join('');

  const tituloGeral = relatorio.ok ? 'Tudo OK' : 'Com problemas';
  const classeGeral = relatorio.ok ? 'ok' : 'erro';

  return `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Status da API de Conversas</title>
    <style>
      :root { color-scheme: light dark; }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        padding: 24px 16px;
        font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
        background: #f6f7f9;
        color: #16181d;
        line-height: 1.45;
      }
      main {
        max-width: 760px;
        margin: 0 auto;
        background: #ffffff;
        border: 1px solid #e2e5ea;
        border-radius: 12px;
        padding: 24px;
      }
      header {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding-bottom: 16px;
        border-bottom: 1px solid #eceef2;
      }
      h1 { margin: 0; font-size: 1.25rem; }
      .geral {
        padding: 6px 12px;
        border-radius: 999px;
        font-weight: 700;
        font-size: 0.9rem;
      }
      .geral.ok { background: #dcfce7; color: #166534; }
      .geral.erro { background: #fee2e2; color: #991b1b; }
      .resumo {
        display: flex;
        flex-wrap: wrap;
        justify-content: space-between;
        gap: 8px;
        margin: 14px 0 18px;
        font-size: 0.92rem;
        color: #4b5563;
      }
      .acoes { display: flex; gap: 14px; }
      .acoes a { color: #2563eb; text-decoration: none; font-weight: 500; }
      .acoes a:hover { text-decoration: underline; }
      ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
      .item {
        display: flex;
        align-items: flex-start;
        gap: 12px;
        padding: 12px 14px;
        border-radius: 8px;
        border: 1px solid #e5e7eb;
        background: #fafafa;
      }
      .item.erro { border-color: #fecaca; background: #fef2f2; }
      .item.alerta { border-color: #fde68a; background: #fffbeb; }
      .badge {
        flex-shrink: 0;
        min-width: 66px;
        text-align: center;
        padding: 3px 8px;
        border-radius: 6px;
        font-size: 0.75rem;
        font-weight: 700;
        margin-top: 2px;
      }
      .badge.ok { background: #16a34a; color: #ffffff; }
      .badge.erro { background: #dc2626; color: #ffffff; }
      .badge.alerta { background: #d97706; color: #ffffff; }
      .info { flex: 1; min-width: 0; }
      .linha-topo {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
      }
      code {
        font-size: 0.82rem;
        background: #eef0f4;
        padding: 1px 6px;
        border-radius: 4px;
        color: #1f2937;
      }
      .tempo { font-size: 0.8rem; color: #6b7280; margin-left: auto; }
      .info p { margin: 4px 0 0; font-size: 0.92rem; color: #374151; word-break: break-word; }
      @media (prefers-color-scheme: dark) {
        body { background: #0f1115; color: #e5e7eb; }
        main { background: #171a21; border-color: #262b36; }
        header { border-bottom-color: #262b36; }
        .resumo { color: #9ca3af; }
        .acoes a { color: #60a5fa; }
        .item { background: #1d212a; border-color: #2c3340; }
        .item.erro { background: #2a1619; border-color: #7f1d1d; }
        .item.alerta { background: #292114; border-color: #78350f; }
        code { background: #262b36; color: #d1d5db; }
        .tempo { color: #9ca3af; }
        .info p { color: #d1d5db; }
      }
    </style>
  </head>
  <body>
    <main>
      <header>
        <h1>Status da API de Conversas</h1>
        <span class="geral ${classeGeral}">${tituloGeral}</span>
      </header>
      <div class="resumo">
        <span>${relatorio.resumo.ok} OK · ${relatorio.resumo.erro} com erro · ${relatorio.resumo.alerta} alerta · verificado em ${escaparHtml(relatorio.verificadoEm)}</span>
        <span class="acoes">
          <a href="">Atualizar</a>
          <a href="?formato=json">Ver em JSON</a>
        </span>
      </div>
      <ul>${cards}</ul>
    </main>
  </body>
</html>`;
}
