// supabase/functions/_shared/aprendizado.ts
//
// Regras PURAS do aprendizado do modo sombra (sem Deno.env, sem rede): máscara
// de dados pessoais, montagem das conversas para o modelo, validação das
// lições devolvidas e o bloco de texto que entra nos prompts do bot.
// A parte com I/O fica em aprendizadoRun.ts / botLicoes.ts.

export type TipoLicao =
  | "linguagem_cliente"
  | "estilo_atendente"
  | "fluxo_agendamento"
  | "situacao"
  | "operacao"
  | "fato"
  | "negocio"
  | "dito_pelo_cliente";
export const TIPOS_DE_LICAO: TipoLicao[] = [
  "linguagem_cliente",
  "estilo_atendente",
  "fluxo_agendamento",
  "situacao",
  "operacao",
  "fato",
  "negocio",
  "dito_pelo_cliente",
];

export type Observacao = {
  chatwoot_conversation_id: number;
  author: "cliente" | "equipe" | "bot" | "bot_rascunho";
  content: string;
  created_at: string;
};

export type LicaoProposta = { kind: TipoLicao; title: string; content: string };

export type LicaoGuardada = {
  id: string;
  kind: TipoLicao;
  title: string;
  content: string;
  evidence_count?: number;
  last_seen_at?: string;
  /** só lidos quando a trava das lições está em 'sombra' ou 'on' */
  teste?: { aprovado?: boolean; exige_dono?: boolean } | null;
  risco?: string | null;
  reviewed_by?: string | null;
};

/** O bot aprende só com o atendente: o que o próprio bot escreveu não ensina nada (issue #232). */
const ROTULO_AUTOR: Partial<Record<Observacao["author"], string>> = {
  cliente: "CLIENTE",
  equipe: "ATENDENTE",
};

const UNID = String.raw`(?!\s*(?:passagens?|pessoas?|vagas?|lugares?|h\b|horas?|reais|min))`;
const RE_RUA = new RegExp(
  String.raw`\b(?:rua|r\.|avenida|av\.?|travessa|tv\.)\s+[^\d,;\n]{1,40}?[,\s]*(?:n[ºo°.]?\s*)?\d{1,5}\b${UNID}`,
  "gi",
);
const RE_LOTE = /\b(?:quadra|qd\.?|casa|lote|bloco|bl\.?|apto\.?|apartamento)\s*(?:n[ºo°.]?\s*)?\d+[a-z]?\b(?:[\s,]+(?:quadra|qd\.?|casa|lote|bloco|bl\.?|apto\.?|apartamento)\s*(?:n[ºo°.]?\s*)?\d+[a-z]?\b)*/gi;

/** Marcadores que mascararDados escreve: lição com qualquer um deles é recusada. */
export const RE_MARCADORES = /\[(telefone|email|link|cpf|rg|cep|conta|chave|cartao|endereco|data)\]/;

/**
 * Esconde dado pessoal (documento, cartão, conta, Pix, endereço, nascimento, telefone,
 * e-mail, link) antes de qualquer texto sair do banco. A ORDEM importa: rótulos primeiro,
 * depois formatos soltos, e só no fim o telefone, que é o mais guloso.
 */
export function mascararDados(texto: string): string {
  return String(texto ?? "")
    .replace(/\bcpf\s*:?\s*[\d.\-/]{6,}/gi, "[cpf]")
    .replace(/\brg\s*:?\s*[\d.\-xX]{5,}(?:\s*[a-z]{2,5}\s*\/\s*[a-z]{2}\b)?/gi, "[rg]")
    .replace(/\bcep\s*:?\s*\d{5}-?\d{3}\b/gi, "[cep]")
    .replace(
      /\bag(?:[eê]ncia|\.)?\s*:?\s*\d[\d.-]*(?:\s*(?:conta(?:\s+corrente|\s+poupan[cç]a)?|c\/c|cc)\s*:?\s*\d[\d.-]*\w?)?/gi,
      "[conta]",
    )
    .replace(/\bconta(?:\s+corrente|\s+poupan[cç]a)?\s*:?\s*\d[\d.-]{3,}\w?/gi, "[conta]")
    .replace(/\bchave(?:\s+pix)?\s*:?\s*(?=\S*[\d@])\S{6,}|\bpix\s*:?\s*(?=\S*[\d@])\S{8,}/gi, "[chave]")
    .replace(/\bcart[aã]o\s*:?\s*\d[\d\s-]{11,22}\d/gi, "[cartao]")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "[chave]")
    .replace(/(?<![\d(])\d(?:[ -]?\d){12,18}(?!\d)/g, "[cartao]")
    .replace(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g, "[cpf]")
    .replace(/\b\d{5}-\d{3}\b/g, "[cep]")
    .replace(RE_RUA, (m) => (/\b(?:[aàá]s|at[eé]|por)\b/i.test(m) ? m : "[endereco]"))
    .replace(RE_LOTE, "[endereco]")
    .replace(/\b\d{1,2}\/\d{1,2}\/(?:19\d\d|20[01]\d)\b/g, "[data]")
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[email]")
    .replace(/https?:\/\/\S+/gi, "[link]")
    .replace(/\+?\(?\d[\d\s().-]{6,}\d/g, (m) => (m.replace(/\D/g, "").length >= 8 ? "[telefone]" : m));
}

/** Conversas em texto corrido, mascaradas, no limite de tamanho do modelo. */
export function montarTranscricoes(
  observacoes: Observacao[],
  { maxConversas = 40, maxCharsPorConversa = 3500 } = {},
): { conversa: number; texto: string }[] {
  const porConversa = new Map<number, Observacao[]>();
  for (const o of observacoes) {
    const lista = porConversa.get(o.chatwoot_conversation_id) ?? [];
    lista.push(o);
    porConversa.set(o.chatwoot_conversation_id, lista);
  }
  const saida: { conversa: number; texto: string }[] = [];
  for (const [conversa, lista] of porConversa) {
    lista.sort((a, b) => a.created_at.localeCompare(b.created_at));
    let texto = "";
    for (const o of lista) {
      const rotulo = ROTULO_AUTOR[o.author];
      if (!rotulo) continue;
      const linha = `${rotulo}: ${mascararDados(o.content).replace(/\s+/g, " ").trim()}\n`;
      if (texto.length + linha.length > maxCharsPorConversa) break;
      texto += linha;
    }
    if (texto.trim()) saida.push({ conversa, texto: texto.trimEnd() });
    if (saida.length >= maxConversas) break;
  }
  return saida;
}

export type ModoTravaLicoes = "off" | "sombra" | "on";

/** settings.bot_licoes_trava: 'off' | 'sombra' | 'on' (texto, ou {modo}); ausente ou inválido = 'off'. */
export function modoDaTrava(valor: unknown): ModoTravaLicoes {
  const v = typeof valor === "object" && valor !== null ? (valor as { modo?: unknown }).modo : valor;
  return v === "sombra" || v === "on" ? v : "off";
}

export type MotivoDeBloqueio = "sem_teste" | "teste_reprovado" | "critica_sem_aprovacao";

/**
 * Trava das lições ativas (item 4.2 do Arion 2.0). 'off' e 'sombra' devolvem TODAS (como antes);
 * 'sombra' só informa quais 'on' bloquearia. 'on' deixa passar só a que tem teste aprovado e é de
 * risco baixo ou foi aprovada por uma pessoa (reviewed_by).
 */
export function licoesQueValem<T extends LicaoGuardada>(
  licoes: T[],
  modo: ModoTravaLicoes,
): { validas: T[]; bloqueariam: { id: string; motivo: MotivoDeBloqueio }[] } {
  if (modo === "off") return { validas: licoes, bloqueariam: [] };
  const validas: T[] = [];
  const bloqueariam: { id: string; motivo: MotivoDeBloqueio }[] = [];
  for (const l of licoes) {
    const motivo: MotivoDeBloqueio | null = !l.teste
      ? "sem_teste"
      : l.teste.aprovado !== true
        ? "teste_reprovado"
        : (l.risco !== "baixo" || l.teste.exige_dono === true) && l.reviewed_by == null
          ? "critica_sem_aprovacao"
          : null;
    if (motivo) bloqueariam.push({ id: l.id, motivo });
    else validas.push(l);
  }
  return { validas: modo === "on" ? validas : licoes, bloqueariam };
}

/**
 * Fato e negócio valem só aprovados; linguagem/estilo/fluxo entram valendo e
 * pedem revisão. Resposta por situação também, a menos que cite número
 * (valor, horário, prazo) — aí é informação e espera o dono aprovar. Operação
 * (parada, plataforma, chegada) vale na hora, com horário e tudo, a menos que
 * cite dinheiro: preço nunca entra sem o dono.
 */
export function statusInicial(kind: TipoLicao, content = "", modo: ModoTravaLicoes = "off"): "ativa" | "proposta" {
  if (kind === "fato" || kind === "negocio") return "proposta";
  // trava 'on' (item 4.2): tipo crítico (mesmo critério de regressaoDaLicaoPura) nunca nasce valendo
  if (modo === "on" && (kind === "operacao" || kind === "situacao")) return "proposta";
  if (kind === "operacao" && /r\$|\breais\b/i.test(content)) return "proposta";
  if (kind === "situacao" && /\d/.test(content)) return "proposta";
  return "ativa";
}

export function normalizarTitulo(t: string): string {
  return String(t ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const RE_TELEFONE_RESTANTE = /\d[\d\s().-]{6,}\d/;

/**
 * Filtra o que o modelo devolveu: tipo conhecido, tamanhos do banco, sem dados
 * pessoais, sem repetir título já existente nem duplicar dentro do lote.
 */
export function validarLicoesNovas(
  brutas: unknown,
  existentes: { kind: string; title: string }[] = [],
): LicaoProposta[] {
  if (!Array.isArray(brutas)) return [];
  const vistos = new Set(existentes.map((e) => `${e.kind}|${normalizarTitulo(e.title)}`));
  const saida: LicaoProposta[] = [];
  for (const b of brutas) {
    const kind = String((b as { kind?: unknown })?.kind ?? "") as TipoLicao;
    const title = String((b as { title?: unknown })?.title ?? "").trim();
    const content = String((b as { content?: unknown })?.content ?? "").trim();
    if (!TIPOS_DE_LICAO.includes(kind)) continue;
    if (title.length < 3 || title.length > 120) continue;
    if (content.length < 10 || content.length > 800) continue;
    const texto = `${title} ${content}`;
    if (RE_MARCADORES.test(texto) || RE_TELEFONE_RESTANTE.test(texto) || mascararDados(texto) !== texto) continue;
    // o que o cliente diz nunca vira preço nem valor (issue #278)
    if (kind === "dito_pelo_cliente" && /r\$|\breais\b|\bvalor\b|\bpre[cç]o\b/i.test(texto)) continue;
    const chave = `${kind}|${normalizarTitulo(title)}`;
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    saida.push({ kind, title, content });
  }
  return saida;
}

const MINIMO_PARA_APRENDER = 20;
const ESPERA_MAXIMA_HORAS = 24;

/**
 * Quando vale rodar o aprendizado sozinho: material de sobra, ou pouco material
 * mas esperando há mais de um dia — assim, em semana fraca, o bot não fica parado.
 */
export function deveAprender({
  pendentes,
  maisAntigaEm,
  agora = new Date(),
}: {
  pendentes: number;
  maisAntigaEm?: string | null;
  agora?: Date;
}): boolean {
  if (pendentes >= MINIMO_PARA_APRENDER) return true;
  if (pendentes <= 0 || !maisAntigaEm) return false;
  const t = new Date(maisAntigaEm).getTime();
  return Number.isFinite(t) && agora.getTime() - t >= ESPERA_MAXIMA_HORAS * 3600 * 1000;
}

/**
 * Ordem das lições no prompt: o que aparece muito sobe, mas o que apareceu há
 * pouco também — senão lição nova nunca entraria e o bot pararia de evoluir.
 */
export function pontuacaoDaLicao(l: LicaoGuardada, agora = new Date()): number {
  const vistas = l.evidence_count ?? 1;
  const t = l.last_seen_at ? new Date(l.last_seen_at).getTime() : Number.NaN;
  const dias = Number.isFinite(t) ? (agora.getTime() - t) / 86400000 : 999;
  const recencia = dias <= 14 ? 3 : dias <= 45 ? 1.5 : 0;
  return vistas + recencia;
}

/** Atualização só vale com texto novo, no tamanho do banco e sem dado pessoal. */
export function conteudoAtualizadoValido(content: unknown): string | null {
  const t = String(content ?? "").trim();
  if (t.length < 10 || t.length > 800) return null;
  if (RE_MARCADORES.test(t) || RE_TELEFONE_RESTANTE.test(t) || mascararDados(t) !== t) return null;
  return t;
}

const TITULO_DO_BLOCO: Record<TipoLicao, string> = {
  linguagem_cliente: "COMO OS CLIENTES COSTUMAM ESCREVER",
  estilo_atendente: "COMO O ATENDENTE COSTUMA RESPONDER",
  fluxo_agendamento: "COMO O ATENDENTE AGENDA AS PASSAGENS",
  situacao: "O QUE RESPONDER EM CADA SITUAÇÃO (jeito do atendente)",
  operacao: "COMO A VIAGEM FUNCIONA NA PRÁTICA (dito pelo atendente: paradas, plataforma, horários de chegada e de passagem)",
  fato: "INFORMAÇÕES DITAS PELO ATENDENTE (aprovadas pelo dono)",
  negocio: "COMO A EMPRESA FUNCIONA (aprovado pelo dono)",
  dito_pelo_cliente:
    "O QUE OS CLIENTES CONTAM (dito por clientes: use para entender e confirmar com eles; nunca afirme como regra, preço, vaga ou horário da empresa)",
};

/**
 * Bloco de texto para os prompts do bot, com as lições dos tipos pedidos.
 * Mais vistas primeiro. O limite é dividido entre os tipos, e o que um não usa passa
 * para o seguinte: dividir por ordem deixava os últimos tipos sem nenhuma lição.
 */
export function blocoDeLicoes(
  licoes: LicaoGuardada[],
  tipos: TipoLicao[],
  { max = 12, maxChars = 2200, agora = new Date() }: { max?: number; maxChars?: number; agora?: Date } = {},
): string {
  const linhas: string[] = [];
  let restante = maxChars;
  tipos.forEach((tipo, i) => {
    const cota = Math.floor(restante / (tipos.length - i));
    const doTipo = licoes
      .filter((l) => l.kind === tipo)
      .sort((a, b) => pontuacaoDaLicao(b, agora) - pontuacaoDaLicao(a, agora))
      .slice(0, max);
    const corpo: string[] = [];
    let usado = 0;
    for (const l of doTipo) {
      const linha = `- ${l.title}: ${l.content}`;
      if (usado + linha.length > cota) break;
      usado += linha.length;
      corpo.push(linha);
    }
    restante -= usado;
    if (corpo.length) linhas.push(`${TITULO_DO_BLOCO[tipo]}:`, ...corpo, "");
  });
  return linhas.join("\n").trim();
}

export type SugestaoDePreco = { tipo: "bairro" | "trecho"; origem: string; destino: string | null; valor: number };

const lugarValido = (t: string) => t.length >= 3 && t.length <= 60 && !/\d{5,}|\[(telefone|email|link)\]/.test(t);

/** Preços que o modelo viu o atendente dizer: bairro ou trecho, valor plausível, sem dado pessoal. */
export function validarSugestoesDePreco(brutas: unknown): SugestaoDePreco[] {
  if (!Array.isArray(brutas)) return [];
  const vistos = new Set<string>();
  const saida: SugestaoDePreco[] = [];
  for (const b of brutas) {
    const bruto = b as { tipo?: unknown; origem?: unknown; destino?: unknown; valor?: unknown };
    const tipo = bruto?.tipo;
    const origem = String(bruto?.origem ?? "").trim();
    const destino = String(bruto?.destino ?? "").trim();
    const valor = Number(bruto?.valor);
    if (tipo !== "bairro" && tipo !== "trecho") continue;
    if (!lugarValido(origem) || (tipo === "trecho" && !lugarValido(destino))) continue;
    if (!Number.isFinite(valor) || valor < 5 || valor > 500) continue;
    const chave = `${tipo}|${normalizarTitulo(origem)}|${tipo === "trecho" ? normalizarTitulo(destino) : ""}|${valor}`;
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    saida.push({ tipo, origem, destino: tipo === "trecho" ? destino : null, valor });
  }
  return saida;
}

export type NotaDeCliente = { customerId: string; notes: string };

/**
 * O que o modelo devolveu sobre clientes recorrentes: só para clientes que
 * estavam nas conversas lidas (o modelo fala "conversa N"), texto no tamanho
 * do banco e sem telefone, e-mail ou link.
 */
export function validarNotasDeClientes(
  brutas: unknown,
  clientePorConversa: Map<number, string>,
): NotaDeCliente[] {
  if (!Array.isArray(brutas)) return [];
  const feitos = new Set<string>();
  const saida: NotaDeCliente[] = [];
  for (const b of brutas) {
    const n = Number((b as { conversa?: unknown })?.conversa);
    const customerId = clientePorConversa.get(n);
    const notes = conteudoAtualizadoValido((b as { resumo?: unknown })?.resumo);
    if (!customerId || !notes || feitos.has(customerId)) continue;
    feitos.add(customerId);
    saida.push({ customerId, notes });
  }
  return saida;
}

/** Bloco do prompt com o que se sabe do cliente que está falando agora. */
export function blocoDoCliente(notes: string | null | undefined): string {
  const t = String(notes ?? "").trim();
  if (!t) return "";
  return `SOBRE ESTE CLIENTE (anotado de conversas anteriores; serve só para personalizar e lembrar — confirme com ele, nunca presuma):
${t}`;
}
