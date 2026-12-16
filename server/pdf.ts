/**
 * pdf.ts
 *
 * Gera PDFs uniformes em formato de chat (balões esquerda/direita, separadores de data,
 * horários, cabeçalho do contato e paginação) para uma conversa ou um grupo de conversas.
 */

import PDFDocument from 'pdfkit';

export type MensagemPdf = {
  criado_em: string;
  direcao: string | null;
  tipo: string | null;
  texto: string | null;
  transcricao?: string | null;
};

export type ConversaPdf = {
  conversa_id: number | string;
  contato_nome: string;
  contato_telefone: string;
  primeira_mensagem?: string;
  ultima_mensagem?: string;
  total_mensagens?: number;
  mensagens: MensagemPdf[];
};

const MARGEM = 40;
const LARGURA_BALAO = 350;
const PAD_X = 10;
const PAD_Y = 7;
const MAX_BLOCO_CHARS = 1800;

// Caracteres extras suportados pela codificação WinAnsi das fontes padrão PDF
const WINANSI_EXTRAS = new Set([
  0x20ac, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160,
  0x2039, 0x0152, 0x017d, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014,
  0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x017e, 0x0178,
]);

/** Limpa caracteres fora de WinAnsi (como emojis) para evitar texto corrompido na fonte Helvetica. */
export function limparTextoPdf(texto: string): string {
  const normalizado = texto
    .replace(/\r\n?/g, '\n')
    .replace(/→/g, '->')
    .replace(/←/g, '<-');

  let saida = '';
  for (const ch of normalizado) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '\n' || ch === '\t') {
      saida += ch;
    } else if (code >= 0x20 && code <= 0x7e) {
      saida += ch;
    } else if (code >= 0xa0 && code <= 0xff) {
      saida += ch;
    } else if (WINANSI_EXTRAS.has(code)) {
      saida += ch;
    }
  }
  return saida.trim();
}

/** Gera um nome seguro em ASCII para uso em `Content-Disposition`. */
export function nomeArquivoSeguro(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
}

function formatarDataBr(criadoEm: string): string {
  const iso = criadoEm.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    const [ano, mes, dia] = iso.split('-');
    return `${dia}/${mes}/${ano}`;
  }
  return iso || 'Data desconhecida';
}

function quebrarTextoLongo(texto: string, maxChars: number): string[] {
  if (texto.length <= maxChars) return [texto];
  const partes: string[] = [];
  let inicio = 0;
  while (inicio < texto.length) {
    let fim = Math.min(inicio + maxChars, texto.length);
    if (fim < texto.length) {
      const quebra = texto.lastIndexOf('\n', fim);
      const espaco = texto.lastIndexOf(' ', fim);
      const corte = Math.max(quebra, espaco);
      if (corte > inicio + maxChars * 0.5) {
        fim = corte + 1;
      }
    }
    partes.push(texto.slice(inicio, fim).trimEnd());
    inicio = fim;
  }
  return partes.filter(Boolean);
}

function montarCorpoMensagem(m: MensagemPdf): string {
  const texto = limparTextoPdf(m.texto ?? '');
  if (texto) return texto;
  const transcricao = limparTextoPdf(m.transcricao ?? '');
  if (transcricao) return `Transcricao: ${transcricao}`;
  return '[Mensagem sem texto]';
}

/** Gera um Buffer PDF estilizado em formato de conversa de chat. */
export async function gerarPdfConversas(
  conversas: ConversaPdf[],
  opcoes: { valorEntrada: string; titulo?: string; subtitulo?: string }
): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: MARGEM, bufferPages: true });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));

  const concluido = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const larguraUtil = doc.page.width - MARGEM * 2;
  const limiteInferior = doc.page.height - MARGEM - 24;
  let y = MARGEM;

  const garantirEspaco = (alturaNecessaria: number) => {
    if (y + alturaNecessaria > limiteInferior) {
      doc.addPage();
      y = MARGEM;
    }
  };

  if (conversas.length > 1) {
    const totalMensagens = conversas.reduce(
      (acc, c) => acc + (c.total_mensagens ?? c.mensagens.length),
      0
    );
    const geradoEm = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
    const titulo = limparTextoPdf(opcoes.titulo || 'Relatorio de Conversas') || 'Relatorio de Conversas';
    const subtitulo = limparTextoPdf(opcoes.subtitulo || '');

    const alturaResumo = subtitulo ? 64 : 50;
    doc.roundedRect(MARGEM, y, larguraUtil, alturaResumo, 8).fillAndStroke('#f1f5f9', '#cbd5e1');

    doc.font('Helvetica-Bold').fontSize(13).fillColor('#0f172a').text(titulo, MARGEM + 12, y + 10, {
      width: larguraUtil - 24,
    });

    doc
      .font('Helvetica')
      .fontSize(9)
      .fillColor('#334155')
      .text(
        `${conversas.length} conversa(s)  |  ${totalMensagens} mensagem(ns)  |  Gerado em ${geradoEm}`,
        MARGEM + 12,
        y + 28,
        { width: larguraUtil - 24 }
      );

    if (subtitulo) {
      doc.font('Helvetica').fontSize(8.5).fillColor('#475569').text(subtitulo, MARGEM + 12, y + 43, {
        width: larguraUtil - 24,
      });
    }

    y += alturaResumo + 14;
  }

  for (let i = 0; i < conversas.length; i++) {
    if (i > 0) {
      doc.addPage();
      y = MARGEM;
    }

    const c = conversas[i];
    const mensagensOrdenadas = [...c.mensagens].sort((a, b) => a.criado_em.localeCompare(b.criado_em));
    const contatoNome = limparTextoPdf(c.contato_nome || 'Contato sem nome') || 'Contato sem nome';
    const telefone = limparTextoPdf(c.contato_telefone || '-');
    const idTexto = limparTextoPdf(String(c.conversa_id));
    const totalMsgs = c.total_mensagens ?? mensagensOrdenadas.length;
    const primeira = c.primeira_mensagem || mensagensOrdenadas[0]?.criado_em || '';
    const ultima = c.ultima_mensagem || mensagensOrdenadas[mensagensOrdenadas.length - 1]?.criado_em || '';
    const periodo = primeira && ultima ? `${primeira} -> ${ultima}` : primeira || '-';

    // Cabeçalho escuro da conversa
    const alturaCabecalho = 54;
    garantirEspaco(alturaCabecalho + 20);
    doc.roundedRect(MARGEM, y, larguraUtil, alturaCabecalho, 8).fill('#1e2433');

    doc
      .font('Helvetica-Bold')
      .fontSize(12)
      .fillColor('#ffffff')
      .text(contatoNome, MARGEM + 14, y + 10, { width: larguraUtil - 28, ellipsis: true, lineBreak: false });

    doc
      .font('Helvetica')
      .fontSize(8.5)
      .fillColor('#cbd5e1')
      .text(`Tel: ${telefone}  |  ID: ${idTexto}`, MARGEM + 14, y + 27, {
        width: larguraUtil - 28,
        ellipsis: true,
        lineBreak: false,
      });

    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor('#94a3b8')
      .text(`Periodo: ${periodo}  |  ${totalMsgs} mensagem(ns)`, MARGEM + 14, y + 39, {
        width: larguraUtil - 28,
        ellipsis: true,
        lineBreak: false,
      });

    y += alturaCabecalho + 14;

    if (mensagensOrdenadas.length === 0) {
      doc.font('Helvetica-Oblique').fontSize(9.5).fillColor('#64748b').text('Nenhuma mensagem nesta conversa.', MARGEM, y);
      y += 20;
      continue;
    }

    let dataAtual = '';

    for (const m of mensagensOrdenadas) {
      const dataDia = m.criado_em.slice(0, 10);
      if (dataDia !== dataAtual) {
        dataAtual = dataDia;
        const rotuloData = formatarDataBr(m.criado_em);
        garantirEspaco(28);
        const larguraPill = 96;
        const xPill = MARGEM + (larguraUtil - larguraPill) / 2;
        doc.roundedRect(xPill, y, larguraPill, 18, 9).fill('#e2e8f0');
        doc
          .font('Helvetica-Bold')
          .fontSize(8)
          .fillColor('#475569')
          .text(rotuloData, xPill, y + 5, { width: larguraPill, align: 'center', lineBreak: false });
        y += 26;
      }

      const recebida = m.direcao === opcoes.valorEntrada;
      const remetenteBase = recebida ? contatoNome : 'Nos';
      const tipoTag = m.tipo && m.tipo !== 'TEXT' ? `  [${limparTextoPdf(m.tipo)}]` : '';
      const topoTexto = `${remetenteBase}${tipoTag}`;
      const hora = limparTextoPdf(m.criado_em.slice(11, 19)) || limparTextoPdf(m.criado_em);
      const blocos = quebrarTextoLongo(montarCorpoMensagem(m), MAX_BLOCO_CHARS);

      for (let b = 0; b < blocos.length; b++) {
        const ehPrimeiro = b === 0;
        const ehUltimo = b === blocos.length - 1;
        const textoBloco = blocos[b];

        const larguraTexto = LARGURA_BALAO - PAD_X * 2;
        doc.font('Helvetica').fontSize(9.5);
        const alturaCorpo = doc.heightOfString(textoBloco, { width: larguraTexto });
        const alturaTopo = ehPrimeiro ? 13 : 0;
        const alturaHora = ehUltimo ? 12 : 0;
        const alturaBalao = PAD_Y * 2 + alturaTopo + alturaCorpo + alturaHora;

        garantirEspaco(alturaBalao);

        const xBalao = recebida ? MARGEM : MARGEM + larguraUtil - LARGURA_BALAO;
        const corFundo = recebida ? '#eef2ff' : '#f3f4f6';
        const corBorda = recebida ? '#c7d2fe' : '#d1d5db';
        const corTopo = recebida ? '#3730a3' : '#374151';

        doc.roundedRect(xBalao, y, LARGURA_BALAO, alturaBalao, 8).fillAndStroke(corFundo, corBorda);

        let cursorY = y + PAD_Y;
        if (ehPrimeiro) {
          doc
            .font('Helvetica-Bold')
            .fontSize(8)
            .fillColor(corTopo)
            .text(topoTexto, xBalao + PAD_X, cursorY, { width: larguraTexto, ellipsis: true, lineBreak: false });
          cursorY += alturaTopo;
        }

        doc
          .font('Helvetica')
          .fontSize(9.5)
          .fillColor('#111827')
          .text(textoBloco, xBalao + PAD_X, cursorY, { width: larguraTexto });
        cursorY += alturaCorpo;

        if (ehUltimo) {
          doc
            .font('Helvetica')
            .fontSize(7.5)
            .fillColor('#6b7280')
            .text(hora, xBalao + PAD_X, cursorY + 2, { width: larguraTexto, align: 'right', lineBreak: false });
        }

        y += alturaBalao + 7;
      }
    }
  }

  // Rodapé com numeração de páginas sem acionar quebra automática de página
  const range = doc.bufferedPageRange();
  for (let p = 0; p < range.count; p++) {
    doc.switchToPage(range.start + p);
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor('#64748b')
      .text(`Pagina ${p + 1} de ${range.count}`, MARGEM, doc.page.height - 26, {
        width: larguraUtil,
        align: 'center',
        lineBreak: false,
      });
  }

  doc.end();
  return concluido;
}
