/**
 * main.ts — front-end: busca conversas na API local e exibe em formato de chat.
 */

type Mensagem = {
  conversa_id: string | number;
  criado_em: string;
  direcao: string | null;
  tipo: string | null;
  texto: string | null;
};

type Conversa = {
  conversa_id: string | number;
  contato_nome: string;
  contato_telefone: string;
  primeira_mensagem: string;
  ultima_mensagem: string;
  total_mensagens: number;
  mensagens: Mensagem[];
};

type Resposta = {
  valorEntrada: string;
  totalMensagens: number;
  limiteAtingido: boolean;
  conversas: Conversa[];
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const form = $<HTMLFormElement>('form-filtros');
const inNome = $<HTMLInputElement>('filtro-nome');
const inPalavra = $<HTMLInputElement>('filtro-palavra');
const inInicio = $<HTMLInputElement>('data-inicio');
const inFim = $<HTMLInputElement>('data-fim');
const chkPeriodo = $<HTMLInputElement>('chk-periodo');
const camposPeriodo = $<HTMLDivElement>('campos-periodo');
const btnBuscar = $<HTMLButtonElement>('btn-buscar');
const btnResumo = $<HTMLButtonElement>('btn-csv-resumo');
const btnDetalhado = $<HTMLButtonElement>('btn-csv-detalhado');
const btnPdfGrupo = $<HTMLButtonElement>('btn-pdf-grupo');
const status = $<HTMLParagraphElement>('status');
const lista = $<HTMLElement>('lista-conversas');
const painel = $<HTMLElement>('painel-chat');

let dados: Resposta | null = null;
const API_BASE = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');

/** Converte "2026-07-24T09:00" ou "...:00" para "2026-07-24 09:00:00". */
function paraSql(valor: string): string {
  const v = valor.replace('T', ' ');
  return v.length === 16 ? `${v}:00` : v;
}

/** Monta a query; datas só entram se "Informar período" estiver marcado. */
function query(): string {
  const p = new URLSearchParams({ filtro: inNome.value.trim() });
  if (inPalavra.value.trim()) p.set('palavra', inPalavra.value.trim());
  if (chkPeriodo.checked) {
    if (inInicio.value) p.set('inicio', paraSql(inInicio.value));
    if (inFim.value) p.set('fim', paraSql(inFim.value));
  }
  return p.toString();
}

function escaparHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Escapa o texto e envolve ocorrências da palavra-chave em <mark>. */
function destacar(texto: string, termo: string): string {
  const seguro = escaparHtml(texto);
  if (!termo) return seguro;
  const re = new RegExp(escaparHtml(termo).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  return seguro.replace(re, (m) => `<mark>${m}</mark>`);
}

function setStatus(texto: string, erro = false): void {
  status.textContent = texto;
  status.classList.toggle('erro', erro);
}

async function buscar(): Promise<void> {
  if (!inNome.value.trim() && !inPalavra.value.trim()) {
    setStatus('Informe o nome do contato ou uma palavra-chave.', true);
    return;
  }
  btnBuscar.disabled = true;
  btnBuscar.classList.add('carregando');
  setStatus('Consultando banco…');
  try {
    const resp = await fetch(`${API_BASE}/api/conversas?${query()}`);
    const json = await resp.json();
    if (!resp.ok) throw new Error(json.erro ?? 'Erro na consulta.');
    dados = json as Resposta;
    const temDados = dados.conversas.length > 0;
    btnResumo.disabled = btnDetalhado.disabled = btnPdfGrupo.disabled = !temDados;
    setStatus(
      temDados
        ? `${dados.conversas.length} conversa(s) · ${dados.totalMensagens} mensagem(ns)` +
            (dados.limiteAtingido ? ' · limite atingido, refine o filtro' : '')
        : chkPeriodo.checked
          ? 'Nenhuma mensagem encontrada no período.'
          : 'Nenhuma mensagem encontrada para este contato.'
    );
    renderLista();
  } catch (e) {
    setStatus((e as Error).message, true);
  } finally {
    btnBuscar.disabled = false;
    btnBuscar.classList.remove('carregando');
  }
}

function renderLista(): void {
  lista.innerHTML = '';
  painel.innerHTML = '<p class="vazio">Selecione uma conversa.</p>';
  dados?.conversas.forEach((c, i) => {
    const item = document.createElement('button');
    item.className = 'item';
    item.id = `conversa-${i}`;
    item.style.animationDelay = `${Math.min(i * 30, 600)}ms`;
    item.innerHTML = `
      <strong>${escaparHtml(c.contato_nome)}</strong>
      <span>${escaparHtml(c.contato_telefone)}</span>
      <small>${c.primeira_mensagem} → ${c.ultima_mensagem.slice(11)}</small>
      <em>${c.total_mensagens}</em>`;
    item.addEventListener('click', () => {
      lista.querySelectorAll('.item').forEach((el) => el.classList.remove('ativo'));
      item.classList.add('ativo');
      renderChat(c);
    });
    lista.appendChild(item);
  });
  (lista.firstElementChild as HTMLButtonElement | null)?.click();
}

function renderChat(c: Conversa): void {
  const entrada = dados!.valorEntrada;
  const termo = inPalavra.value.trim();
  painel.innerHTML = `
    <div class="chat-topo">
      <div>
        <h2>${escaparHtml(c.contato_nome)}</h2>
        <span>${escaparHtml(c.contato_telefone)} · ${escaparHtml(String(c.conversa_id))}</span>
      </div>
      <button id="btn-pdf-conversa" type="button" class="btn btn-mini">Baixar PDF</button>
    </div>
    <div class="mensagens">
      ${c.mensagens
        .map((m) => {
          const lado = m.direcao === entrada ? 'recebida' : 'enviada';
          const tipo = m.tipo && m.tipo !== 'TEXT' ? `<span class="tag">${escaparHtml(m.tipo)}</span>` : '';
          return `<div class="bolha ${lado}">${tipo}<p>${destacar(m.texto ?? '', termo)}</p><time>${m.criado_em}</time></div>`;
        })
        .join('')}
    </div>`;
  $<HTMLButtonElement>('btn-pdf-conversa').addEventListener('click', () => baixarPdfConversa(c.conversa_id));
}

function baixar(modo: 'resumo' | 'detalhado'): void {
  window.location.href = `${API_BASE}/api/csv?modo=${modo}&${query()}`;
}

function baixarPdfGrupo(): void {
  window.location.href = `${API_BASE}/api/pdf?${query()}`;
}

function baixarPdfConversa(id: string | number): void {
  window.location.href = `${API_BASE}/api/conversas/${encodeURIComponent(String(id))}/pdf`;
}

// Mostra/esconde os campos de período; obrigatórios só quando marcado
chkPeriodo.addEventListener('change', () => {
  camposPeriodo.hidden = !chkPeriodo.checked;
  inInicio.required = inFim.required = chkPeriodo.checked;
  if (chkPeriodo.checked) inInicio.focus();
});

form.addEventListener('submit', (e) => {
  e.preventDefault();
  void buscar();
});
btnResumo.addEventListener('click', () => baixar('resumo'));
btnDetalhado.addEventListener('click', () => baixar('detalhado'));
btnPdfGrupo.addEventListener('click', baixarPdfGrupo);
