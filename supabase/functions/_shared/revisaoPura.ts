// supabase/functions/_shared/revisaoPura.ts
//
// Revisor de reservas (issue #339) — regras PURAS, sem rede. O modelo relê a
// conversa e aponta o que parece errado em cada reserva futura; aqui o código decide
// o que pode ser corrigido sozinho, o que vira pendência e o que é descartado:
//   - só corrige sozinho o que tem EVIDÊNCIA LITERAL na conversa (a frase do cliente
//     ou da equipe que prova o erro) e certeza alta, num campo permitido;
//   - o que não tem prova é descartado (o modelo não inventa correção);
//   - tipo (passagem/encomenda), nome e o que tem certeza média/baixa viram pendência;
//   - preço NUNCA vem do modelo: é recalculado pela tabela (precoRevisado);
//   - duplicada na mesma viagem criada pelo bot: cancela a mais nova (fica no histórico).

import { normalizarTexto, TAG_FINAL } from "./grafia.ts";
import { lugaresContraOSentido, REGRA_DO_LUGAR } from "./ladoDaRota.ts";
import { nomeEscritoNaConversa } from "./sentinelaPura.ts";
import { ehMarcaDeAgendado, ehMarcaDeCorrecao, nomePareceEndereco, viagemDeHojeJaSaiu } from "./rascunhoPuro.ts";

/** Uma fala da conversa (cliente ou equipe) com a hora em que foi escrita. */
export type FalaDaRevisao = { em: string; texto: string; quem?: "cliente" | "equipe" };

/**
 * A prova pode juntar várias falas ("EQUIPE: Qual dia mesmo da sua viagem? / CLIENTE: Sábado",
 * issue #377): separa nas partes (" / ", quebra de linha, "|", "…") e tira a hora e o rótulo de
 * quem falou. "14/11" (sem espaço) não é separador. Partes com menos de 3 letras são ignoradas.
 */
export function partesDaEvidencia(evidencia: string | null | undefined): string[] {
  return String(evidencia ?? "")
    .split(/\s+\/\s+|\n|\s*\|\s*|…|\.{3}/)
    .map((p) => p.replace(/^\s*(\[[^\]]*\]\s*)?(cliente|equipe|bot)\s*:\s*/i, ""))
    .map((p) => normalizarTexto(p))
    .filter((p) => p.replace(/\s/g, "").length >= 3);
}

/**
 * Quando foi escrita a prova (null se não achou): a fala mais recente que contém a ÚLTIMA parte —
 * numa prova "pergunta / resposta", vale a hora da resposta.
 */
export function horaDaEvidencia(evidencia: string, falas: FalaDaRevisao[]): string | null {
  const e = partesDaEvidencia(evidencia).at(-1);
  if (!e) return null;
  let achada: string | null = null;
  for (const f of falas) if (` ${normalizarTexto(f.texto)} `.includes(e) && (!achada || f.em > achada)) achada = f.em;
  return achada;
}

export type ReservaRevisada = {
  id: string;
  data: string; // AAAA-MM-DD
  direcao: "ida" | "volta";
  trip_id: string;
  ponto: string | null;
  bairro: string | null;
  embarque: string | null;
  desembarque: string | null;
  quantidade: number;
  valor: number | null;
  tipo: "passagem" | "encomenda";
  status: string;
  criada_pelo_bot: boolean;
  criada_em: string;
};

export const CAMPOS_DA_REVISAO = [
  "data",
  "sentido",
  "ponto",
  "bairro",
  "embarque",
  "desembarque",
  "quantidade",
  "tipo",
  "nome",
] as const;
export type CampoDaRevisao = (typeof CAMPOS_DA_REVISAO)[number];

/** Colunas da reserva que correspondem a cada campo da revisão (para ler a auditoria). */
const COLUNAS_DO_CAMPO: Record<string, CampoDaRevisao[]> = {
  trip_id: ["data", "sentido"],
  route_point_id: ["ponto"],
  quantity: ["quantidade"],
  pickup_neighborhood: ["bairro"],
  pickup_detail: ["embarque"],
  street: ["embarque"],
  reference_point: ["embarque"],
  dropoff_location: ["desembarque"],
  dropoff_area: ["desembarque"],
  dropoff_detail: ["desembarque"],
  type: ["tipo"],
};

/** Uma linha de audit_logs de uma reserva. */
export type MudancaAuditada = {
  before_data?: Record<string, unknown> | null;
  after_data?: Record<string, unknown> | null;
  performed_by?: string | null;
  performed_at: string;
};

/**
 * Quando uma PESSOA (equipe ou Assistente — qualquer ator que não seja o bot) mudou
 * cada campo da reserva pela última vez (issue #389). O que a pessoa mudou vence o que
 * o cliente escreveu antes: o revisor não desfaz.
 */
export function camposMudadosPelaEquipe(
  logs: MudancaAuditada[],
  botId: string | null,
): Partial<Record<CampoDaRevisao, string>> {
  const out: Partial<Record<CampoDaRevisao, string>> = {};
  for (const l of logs ?? []) {
    if (!l.performed_by || l.performed_by === botId || !l.before_data || !l.after_data) continue;
    for (const [coluna, campos] of Object.entries(COLUNAS_DO_CAMPO)) {
      if (JSON.stringify(l.before_data[coluna] ?? null) === JSON.stringify(l.after_data[coluna] ?? null)) continue;
      for (const c of campos) if (!out[c] || l.performed_at > (out[c] as string)) out[c] = l.performed_at;
    }
  }
  return out;
}

/** Campos que o revisor corrige sozinho (com evidência e certeza alta). */
const CORRIGE_SOZINHO: CampoDaRevisao[] = ["data", "sentido", "ponto", "bairro", "embarque", "desembarque", "quantidade"];

export type Achado = {
  reserva_id: string;
  campo: CampoDaRevisao;
  valor_atual: string | null;
  valor_correto: string | null;
  evidencia: string;
  quem_errou: "bot" | "cliente" | "equipe" | "desconhecido";
  certeza: "alta" | "media" | "baixa";
  explicacao: string;
};

export type Correcao = {
  reserva_id: string;
  data?: string;
  sentido?: "ida" | "volta";
  ponto?: string;
  bairro?: string | null;
  embarque?: string | null;
  desembarque?: string | null;
  quantidade?: number;
  motivos: string[];
};

/**
 * A correção muda algo que a mensagem de atualização mostra ao cliente (dia, sentido, embarque,
 * quantidade)? Só o desembarque, não: ele não aparece na mensagem (#403), então não avisa (#564).
 */
export function mudaOQueOClienteVe(c: Correcao): boolean {
  return (["data", "sentido", "ponto", "bairro", "embarque", "quantidade"] as const).some((k) => k in c);
}

const DATA = /^\d{4}-\d{2}-\d{2}$/;
const txt = (v: unknown, max = 200): string | null => {
  const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : typeof v === "number" ? String(v) : "";
  return s ? s : null;
};
const mesmo = (a: unknown, b: unknown) => normalizarTexto(String(a ?? "")) === normalizarTexto(String(b ?? ""));

/**
 * A frase citada está mesmo na conversa (sem acento/caixa/pontuação; pelo menos 3 letras)?
 * Prova com várias falas: TODAS as partes têm de estar na conversa (issue #377).
 */
export function evidenciaNaConversa(evidencia: string | null | undefined, conversa: string): boolean {
  const partes = partesDaEvidencia(evidencia);
  if (partes.length === 0) return false;
  const c = ` ${normalizarTexto(conversa)} `;
  return partes.every((p) => c.includes(p));
}

/** Converte o que o modelo devolveu em achados válidos (descarta o que vier torto). */
export function achadosValidos(bruto: unknown): Achado[] {
  const lista = Array.isArray(bruto) ? bruto : [];
  const out: Achado[] = [];
  for (const a of lista as Record<string, unknown>[]) {
    const campo = String(a?.campo ?? "") as CampoDaRevisao;
    if (!CAMPOS_DA_REVISAO.includes(campo)) continue;
    const reserva = txt(a.reserva_id, 60);
    const evidencia = txt(a.evidencia, 400);
    if (!reserva || !evidencia) continue;
    const certeza = a.certeza === "alta" || a.certeza === "media" ? a.certeza : "baixa";
    const quem = ["bot", "cliente", "equipe"].includes(String(a.quem_errou)) ? (a.quem_errou as Achado["quem_errou"]) : "desconhecido";
    out.push({
      reserva_id: reserva,
      campo,
      valor_atual: txt(a.valor_atual),
      valor_correto: txt(a.valor_correto),
      evidencia,
      quem_errou: quem,
      certeza,
      explicacao: txt(a.explicacao, 300) ?? "",
    });
  }
  return out;
}

const semAcento = (t: string) => t.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
/** Alguma palavra do valor (4 letras ou mais) está na prova escrita? */
/**
 * Cadastro sem nome e o cliente escreveu o nome (o bot pede na confirmação, issue #579): grava sozinho,
 * com a frase do CLIENTE como prova (nunca o perfil do WhatsApp). Só UM nome de pessoa (1 a 4 palavras,
 * sem "e"/vírgula: "nomes do casal" fica com a equipe), com todas as palavras numa mesma fala do cliente.
 * Devolve o nome e os achados de nome que ele resolve; null = segue como pendência.
 */
export function nomeParaOCadastro(
  achados: Achado[],
  ctx: { nomeAtual: string | null | undefined; falas: FalaDaRevisao[] },
): { nome: string; resolvidos: Achado[] } | null {
  if (String(ctx.nomeAtual ?? "").trim()) return null;
  const deNome = achados.filter((a) => a.campo === "nome" && (a.certeza === "alta" || a.certeza === "media") && a.valor_correto);
  const nomes = [...new Set(deNome.map((a) => String(a.valor_correto).trim().replace(/\s+/g, " ")))];
  if (nomes.length !== 1) return null;
  const nome = nomes[0];
  const palavras = normalizarTexto(nome).split(" ").filter(Boolean);
  if (!/^[\p{L}' ]+$/u.test(nome) || palavras.length > 4 || palavras.includes("e") || nomePareceEndereco(nome)) return null;
  const doCliente = ctx.falas.filter((f) => f.quem === "cliente").map((f) => ` ${normalizarTexto(f.texto)} `);
  if (!doCliente.some((t) => palavras.every((p) => t.includes(` ${p} `)))) return null;
  // nome de outra pessoa ("pra minha mãe Ana") não vai para o cadastro deste telefone (issue #583)
  if (!nomeEscritoNaConversa(nome, ctx.falas)) return null;
  return { nome, resolvidos: deNome };
}

export function valorNaProva(valor: string | null | undefined, evidencia: string | null | undefined): boolean {
  const prova = ` ${semAcento(String(evidencia ?? "")).replace(/[^a-z0-9 ]+/g, " ")} `;
  return semAcento(String(valor ?? ""))
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((p) => p.length >= 4)
    .some((p) => prova.includes(` ${p} `));
}

/** Campo da reserva sem informação: vazio, "—" ou "a confirmar" ("Em casa (bairro)" é informação: deixar em casa). */
export function campoVazio(v: string | null | undefined): boolean {
  const t = String(v ?? "").trim();
  return !t || /^(—|-|endere[cç]o a confirmar|a confirmar)$/i.test(t);
}

/**
 * Volta sem desembarque não é pendência: é em São Luís (dono, 23/11 — issue #497). Vale quando a reserva
 * está vazia e o achado não traz lugar nenhum (ou só "São Luís"); lugar que o cliente escreveu continua.
 */
export function soFaltaDesembarqueDaVolta(a: Achado, reserva: ReservaRevisada | undefined): boolean {
  if (a.campo !== "desembarque" || reserva?.direcao !== "volta" || !campoVazio(reserva.desembarque)) return false;
  const lugar = normalizarTexto(a.valor_correto ?? "");
  return campoVazio(a.valor_correto) || /^(em )?(sao luis|slz|sao luis ma|nao informado|nao informada)$/.test(lugar);
}

const RE_MAIS_VAGA = / mais (\d+|um|uma|dois|duas|tres) (vagas?|passage(m|ns)|lugar(es)?|pessoas?|cadeiras?) /;
const RE_TRECHO = / (?:de|do|da) ((?:\w+ )?\w+) (?:pra|para|pro|ate) ((?:\w+ )?\w+) /;

/**
 * A prova da quantidade é outro pedido (issue #548)? "mais 1 vaga", "mais uma passagem", ou um trecho
 * ("de Miranda pro Entroncamento") cuja origem ou destino não está na reserva. Vira pendência.
 */
export function outroPedidoNaProva(evidencia: string, r: Pick<ReservaRevisada, "ponto" | "bairro" | "embarque" | "desembarque">): boolean {
  const n = ` ${normalizarTexto(evidencia)} `;
  if (RE_MAIS_VAGA.test(n)) return true;
  const m = n.match(RE_TRECHO);
  if (!m) return false;
  const daReserva = [r.ponto, r.bairro, r.embarque, r.desembarque, "São Luís"].filter(Boolean).join(" ");
  return !valorNaProva(m[1], daReserva) || !valorNaProva(m[2], daReserva);
}

const RE_INDEVIDA = /indevid|por engano|nao (pediu|pediram|solicitou|pedia)|sem (o cliente )?pedir|nao foi pedid/;

/**
 * O revisor diz, na observação, que uma reserva do bot é indevida ("o cliente não pediu") e cita entre
 * aspas um trecho que está na conversa (issue #548)? Vai para a faixa vermelha; nunca cancela sozinho.
 */
export function observacaoDeReservaIndevida(
  observacoes: string | null | undefined,
  reservas: Pick<ReservaRevisada, "criada_pelo_bot">[],
  conversa: string,
): boolean {
  if (!observacoes || !RE_INDEVIDA.test(normalizarTexto(observacoes))) return false;
  if (!reservas.some((r) => r.criada_pelo_bot)) return false;
  return [...observacoes.matchAll(/["“”]([^"“”]{3,})["“”]/g)].some((m) => evidenciaNaConversa(m[1], conversa));
}

/**
 * Decide o destino de cada achado: corrigir sozinho, pendência para a equipe ou descartar.
 * Achados da mesma reserva viram UMA correção (dia + sentido + ponto juntos).
 */
export function decidirRevisao(
  achados: Achado[],
  ctx: {
    reservas: ReservaRevisada[];
    conversa: string;
    hoje: string;
    pontos: { ida: string[]; volta: string[] };
    /** falas com hora: dia e sentido só mudam sozinhos se a prova veio DEPOIS da reserva */
    falas?: FalaDaRevisao[];
    /** "HH:MM" em São Luís: viagem que já saiu não é mexida */
    horaAgora?: string | null;
    /** por reserva, quando uma pessoa mudou cada campo (camposMudadosPelaEquipe) — issue #389 */
    mudancasDaEquipe?: Record<string, Partial<Record<CampoDaRevisao, string>>>;
    /**
     * A equipe marcou "Atualizado ☑️" (issue #410): é a confirmação de que a conversa vale. Corrige
     * com certeza média ou alta, inclusive dia e sentido, sem esperar prova escrita depois da reserva.
     */
    confirmadoPelaEquipe?: boolean;
    /** para conferir se embarque/desembarque combinam com o sentido (issue #426) */
    bairros?: { neighborhood: string }[];
    locaisDeOutros?: string[];
  },
): { correcoes: Correcao[]; pendencias: Achado[]; descartados: Achado[] } {
  const porId = new Map(ctx.reservas.map((r) => [r.id, r]));
  const correcoes = new Map<string, Correcao>();
  const pendencias: Achado[] = [];
  const descartados: Achado[] = [];
  for (const a of achados) {
    const r = porId.get(a.reserva_id);
    if (!r || !evidenciaNaConversa(a.evidencia, ctx.conversa)) {
      descartados.push(a);
      continue;
    }
    // viagem que já saiu (ou já passou) não é mexida
    if (r.data < ctx.hoje || (r.data === ctx.hoje && viagemDeHojeJaSaiu(r.direcao, ctx.horaAgora))) {
      descartados.push(a);
      continue;
    }
    const valor = a.valor_correto;
    // "corrigir" para o mesmo valor não é achado
    const atual = { data: r.data, sentido: r.direcao, ponto: r.ponto, bairro: r.bairro, embarque: r.embarque, desembarque: r.desembarque, quantidade: String(r.quantidade) }[
      a.campo as "data"
    ];
    if (a.campo !== "tipo" && a.campo !== "nome" && valor != null && mesmo(valor, atual)) {
      descartados.push(a);
      continue;
    }
    const hora = ctx.falas ? horaDaEvidencia(a.evidencia, ctx.falas) : null;
    // a equipe (ou o Assistente) mudou este campo à mão: vence o que o cliente escreveu ANTES.
    // Só se o cliente escreveu DEPOIS da mudança vira pendência; o revisor nunca desfaz sozinho (#389)
    const mudouEm = ctx.mudancasDaEquipe?.[r.id]?.[a.campo];
    const posterior = !!hora && Date.parse(hora) > Date.parse(r.criada_em);
    if (mudouEm) {
      // com o "Atualizado ☑️", o que o cliente escreveu depois da mudança à mão vale (issue #410)
      const depoisDaMudanca = !!hora && Date.parse(hora) > Date.parse(mudouEm);
      if (!(ctx.confirmadoPelaEquipe && depoisDaMudanca)) {
        if (depoisDaMudanca) pendencias.push(a);
        else descartados.push(a);
        continue;
      }
    }
    // o cliente (ou a equipe) corrigiu DEPOIS de a reserva ser criada: é a confirmação (issue #343)
    const mudaAViagem = a.campo === "data" || a.campo === "sentido";
    let ok = CORRIGE_SOZINHO.includes(a.campo) &&
      (a.certeza === "alta" || (a.certeza === "media" && (ctx.confirmadoPelaEquipe || (posterior && !mudaAViagem))));
    // dia e sentido mudam a viagem inteira: só sozinho se o cliente/equipe disse DEPOIS da reserva
    // ("na verdade é dia 15"). Prova anterior pode ser de outro pedido — a equipe confere.
    // Com o "Atualizado ☑️" a equipe já conferiu (issue #410).
    if (ok && mudaAViagem && !ctx.confirmadoPelaEquipe) ok = posterior;
    // campo VAZIO (embarque, desembarque, bairro) preenchido com o que está na conversa: não apaga
    // nada, então certeza média basta, mesmo com a prova antes da reserva (issue #464)
    // E o valor tem de estar na própria prova (uma palavra dele, de 4 letras ou mais): o modelo não
    // pode tirar um bairro de uma frase que não fala dele.
    if (!ok && campoVazio(atual) && ["embarque", "desembarque", "bairro"].includes(a.campo) && (a.certeza === "alta" || a.certeza === "media")) {
      ok = !!valor && !campoVazio(valor) && valorNaProva(valor, a.evidencia);
    }
    const c = correcoes.get(r.id) ?? { reserva_id: r.id, motivos: [] };
    if (ok) {
      switch (a.campo) {
        case "data":
          ok = !!valor && DATA.test(valor) && valor >= ctx.hoje;
          if (ok) c.data = valor as string;
          break;
        case "sentido":
          ok = valor === "ida" || valor === "volta";
          if (ok) c.sentido = valor as "ida" | "volta";
          break;
        case "ponto": {
          const p = String(valor ?? "").toLowerCase();
          ok = !!p && [...ctx.pontos.ida, ...ctx.pontos.volta].includes(p);
          if (ok) c.ponto = p;
          break;
        }
        case "quantidade": {
          const q = Number(valor);
          // "mais 1 vaga" ou outro trecho é OUTRO pedido, não aumento desta reserva (issue #548)
          ok = Number.isInteger(q) && q >= 1 && q <= 10 && !outroPedidoNaProva(a.evidencia, r);
          if (ok) c.quantidade = q;
          break;
        }
        case "bairro":
          c.bairro = valor;
          break;
        case "embarque":
          ok = !!valor;
          if (ok) c.embarque = valor;
          break;
        case "desembarque":
          c.desembarque = valor;
          break;
      }
    }
    if (!ok) {
      pendencias.push(a);
      continue;
    }
    c.motivos.push(`${a.campo}: ${a.valor_atual ?? "—"} → ${valor ?? "—"} ("${a.evidencia}")`);
    correcoes.set(r.id, c);
  }
  // sentido mudou: o ponto tem de existir no novo sentido; senão a correção inteira vira pendência
  const finais: Correcao[] = [];
  for (const c of correcoes.values()) {
    const r = porId.get(c.reserva_id) as ReservaRevisada;
    const sentido = c.sentido ?? r.direcao;
    const ponto = c.ponto ?? r.ponto;
    if (ponto && !ctx.pontos[sentido].includes(ponto)) {
      for (const a of achados.filter((x) => x.reserva_id === c.reserva_id && CORRIGE_SOZINHO.includes(x.campo))) {
        if (!pendencias.includes(a)) pendencias.push(a);
      }
      continue;
    }
    // Ida ↔ Volta: quem sobe vira quem desce. O endereço de São Luís passa para o outro lado
    // junto com o sentido, senão a Volta "sai do condomínio e desce na praça" (issue #401)
    if (c.sentido && c.sentido !== r.direcao && !("embarque" in c && "desembarque" in c)) {
      const saoLuis = [r.embarque, r.bairro].filter(Boolean).join(", ") || null;
      const interior = r.desembarque || null;
      if (saoLuis || interior) {
        // o lado que o revisor já corrigiu com prova fica; o outro troca com o sentido
        if (!("embarque" in c)) c.embarque = c.sentido === "volta" ? interior : saoLuis;
        if (!("desembarque" in c)) c.desembarque = c.sentido === "volta" ? saoLuis : interior;
        if (c.sentido === "volta") c.bairro = null;
        c.motivos.push(`embarque e desembarque trocados com o sentido: "${r.embarque ?? "—"}" ↔ "${r.desembarque ?? "—"}"`);
        for (const a of achados.filter((x) => x.reserva_id === c.reserva_id && (x.campo === "embarque" || x.campo === "desembarque"))) {
          const i = pendencias.indexOf(a);
          if (i >= 0) pendencias.splice(i, 1);
        }
      }
    }
    // O LUGAR DIZ O SENTIDO (issue #426): a correção não pode deixar embarque/desembarque contra o sentido
    const depois = {
      direction: c.sentido ?? r.direcao,
      route_point_code: c.ponto ?? r.ponto,
      pickup_detail: "embarque" in c ? c.embarque ?? null : r.embarque,
      pickup_neighborhood: "bairro" in c ? c.bairro ?? null : r.bairro,
      dropoff_location: "desembarque" in c ? c.desembarque ?? null : r.desembarque,
      type: r.tipo,
    };
    const contra = lugaresContraOSentido(depois, { bairros: ctx.bairros, locaisDeOutros: ctx.locaisDeOutros });
    if (contra) {
      for (const a of achados.filter((x) => x.reserva_id === c.reserva_id && CORRIGE_SOZINHO.includes(x.campo))) {
        if (!pendencias.includes(a)) pendencias.push(a);
      }
      continue;
    }
    finais.push(c);
  }
  // reserva futura que JÁ está com o lugar contra o sentido e nenhuma correção mexeu: pendência
  const corrigidas = new Set(finais.map((c) => c.reserva_id));
  for (const r of ctx.reservas) {
    if (corrigidas.has(r.id) || !["confirmada", "pendente"].includes(r.status)) continue;
    if (r.data < ctx.hoje || (r.data === ctx.hoje && viagemDeHojeJaSaiu(r.direcao, ctx.horaAgora))) continue;
    if (pendencias.some((a) => a.reserva_id === r.id)) continue;
    const contra = lugaresContraOSentido(
      { direction: r.direcao, route_point_code: r.ponto, pickup_detail: r.embarque, pickup_neighborhood: r.bairro, dropoff_location: r.desembarque, type: r.tipo },
      { bairros: ctx.bairros, locaisDeOutros: ctx.locaisDeOutros },
    );
    if (contra) {
      pendencias.push({
        reserva_id: r.id,
        campo: "sentido",
        valor_atual: r.direcao,
        valor_correto: null,
        evidencia: "",
        quem_errou: "desconhecido",
        certeza: "media",
        explicacao: `O lugar não combina com o sentido: ${contra}. Confira com o passageiro se é Ida ou Volta.`,
      });
    }
  }
  return {
    correcoes: finais,
    pendencias: pendencias.filter((a) => !soFaltaDesembarqueDaVolta(a, ctx.reservas.find((r) => r.id === a.reserva_id))),
    descartados,
  };
}

/**
 * Reservas duplicadas na mesma viagem do mesmo passageiro. Se todas as repetidas foram
 * criadas pelo bot, cancela as mais novas e fica a mais antiga; se a equipe criou alguma,
 * é pendência (a equipe pode ter lançado de propósito).
 */
export function duplicadasDaRevisao(reservas: ReservaRevisada[]): { cancelar: string[]; pendentes: string[][] } {
  const ativas = reservas.filter((r) => r.status === "confirmada" || r.status === "pendente");
  const porViagem = new Map<string, ReservaRevisada[]>();
  for (const r of ativas) porViagem.set(r.trip_id, [...(porViagem.get(r.trip_id) ?? []), r]);
  const cancelar: string[] = [];
  const pendentes: string[][] = [];
  for (const grupo of porViagem.values()) {
    if (grupo.length < 2) continue;
    const ordem = [...grupo].sort((a, b) => a.criada_em.localeCompare(b.criada_em));
    const [, ...repetidas] = ordem;
    if (repetidas.every((r) => r.criada_pelo_bot)) cancelar.push(...repetidas.map((r) => r.id));
    else pendentes.push(ordem.map((r) => r.id));
  }
  return { cancelar, pendentes };
}

/**
 * Preço depois da revisão: a tabela manda quando a reserva está sem valor, ou quando o
 * valor foi posto pelo bot e não bate com a tabela. Valor que a equipe mudou à mão fica.
 */
export function precoRevisado(p: { atual: number | null; tabela: number | null; alteradoPelaEquipe: boolean }): number | null {
  if (p.tabela == null || !(p.tabela > 0)) return null;
  const atual = Number(p.atual ?? 0);
  if (!(atual > 0)) return p.tabela;
  if (!p.alteradoPelaEquipe && atual !== p.tabela) return p.tabela;
  return null;
}

/** Reservas em texto para o modelo comparar com a conversa. */
export function reservasParaOPrompt(reservas: ReservaRevisada[], nomesDosPontos: Record<string, string>): string {
  if (!reservas.length) return "(nenhuma)";
  return reservas
    .map((r) =>
      [
        `- reserva_id=${r.id}`,
        `${r.direcao === "ida" ? "Ida" : "Volta"} ${r.data.split("-").reverse().slice(0, 2).join("/")} (${r.data})`,
        `tipo ${r.tipo}`,
        `ponto ${r.ponto ?? "?"}${r.ponto && nomesDosPontos[r.ponto] ? ` (${nomesDosPontos[r.ponto]})` : ""}`,
        r.bairro ? `bairro ${r.bairro}` : null,
        `embarque "${r.embarque ?? ""}"`,
        `desembarque "${r.desembarque ?? ""}"`,
        `${r.quantidade} passagem(ns)`,
        `status ${r.status}`,
        r.criada_pelo_bot ? "lançada pelo bot" : "lançada pela equipe",
      ].filter(Boolean).join(" · ")
    )
    .join("\n");
}

/** Instruções do revisor: crítico, mas só aponta o que a conversa prova. */
export function instrucoesDoRevisor(ctx: { pontos: string; hoje: string; extras?: string }): string {
  return `Você é o REVISOR de reservas da AriTur (vans entre São Luís e Pirapemas/Cantanhede, MA). Hoje é ${ctx.hoje}.
Você recebe as reservas FUTURAS de um passageiro e a conversa do WhatsApp dele com a equipe. Compare CADA campo de cada reserva com o que foi pedido e combinado na conversa e aponte TODO erro, por menor que seja — do bot, do cliente (ex.: escreveu o dia errado e corrigiu depois) ou da equipe.

O que conferir em cada reserva:
- dia e sentido (Ida = sai de São Luís; Volta = sai de Pirapemas/Cantanhede). O SENTIDO SAI DA ORDEM DAS PARADAS (dono, 14/11): a Ida vai São Luís → Bacabeira → Santa Rita → Entroncamento → Miranda → Matões → Cantanhede → Campestre → Pirapemas; a Volta faz o caminho contrário, saindo de Pirapemas. Destino DEPOIS da origem nessa ordem = IDA; ANTES = VOLTA. Pense como o motorista: "de Pirapemas pra Cantanhede" é Volta; "de Cantanhede pra Pirapemas" é IDA (a Volta já passou por Cantanhede vinda de Pirapemas, não tem como ir a Pirapemas); saindo de São Luís é sempre Ida; saindo de Pirapemas é sempre Volta. "Hoje", "amanhã", "sexta" contam do dia em que a mensagem foi escrita. O que o cliente corrigiu depois vale ("não, é dia 15").
- ${REGRA_DO_LUGAR} Ex.: "aguardo vcs no retorno" é Ida no Retorno; "Rua X, Pirapemas" como embarque é Volta; "vou ficar no Cohatrac" é Volta (desce em São Luís).
- ponto de embarque (códigos abaixo), bairro (busca em casa), embarque (rua/referência), desembarque, quantidade, tipo (passagem/encomenda).
- endereço trocado de lugar: rua/referência da cidade de embarque gravada como desembarque (na Volta, rua de Cantanhede/Pirapemas no desembarque), ou o NOME do passageiro lido como lugar ("De Cantanhede pra Luís / Maria Souza / Rua X perto do banco": "Luís" = São Luís, "Maria Souza" = nome, a rua = embarque). Confira cada parte do que o cliente escreveu e onde ela foi parar. Rua com nome de cidade ("Rua Santa Rita", "Av. Colombo") é só a rua, não a cidade do caminho.
- quantidade: é o número que o cliente PEDIU. Frase de costume ("eu e minhas filhas viajamos sempre com vocês") não pede mais vagas: não aponte. N passagens com desembarques diferentes na mesma viagem formam UMA reserva de N (todas têm de estar reservadas).
- Criança de até 5 anos vai no colo e NÃO conta na quantidade ("2 adultos e uma criança", "3 anos" = 2 passagens); a partir dos 6 conta e paga inteira. Não aponte a quantidade por causa de criança de colo.
- "Estrada de Pirapemas" fica entre as duas cidades, mais perto de Cantanhede: em geral o ponto é Cantanhede, não é contradição.
- Cajuí (rua do Cajuí, entrada do Cajuí) e Jardim Botânico são em Cantanhede: na Volta são EMBARQUE, nunca desembarque.
- Pirapemas até Cantanhede é Volta válida (passagem extra).
- Busca em casa com o BAIRRO e sem rua está completa (o taxista só precisa do bairro): não aponte nem peça o endereço.
- Volta SEM desembarque não é erro nem dúvida: é em São Luís. Não aponte, não ponha em observacoes e não peça ação da equipe só por isso. Aponte só se o cliente ESCREVEU onde desce e a reserva não tem esse lugar (ou tem outro).
- apartamento/bloco/casa mandados depois são complemento: o endereço tem de manter a rua e o condomínio.
- DESISTÊNCIA: o CLIENTE deu a entender, depois da reserva, com QUALQUER palavra, que não vai nesta viagem (julgue a intenção, não a frase: "estou desmarcando", "não irei amanhã", "arrumei carona", "deu um problema aqui, fica pra lá") → ponha em cancelamentos (reserva_id + trecho LITERAL do cliente + certeza), não em achados nem em observacoes. Remarcar ("passa pra quarta") é mudança de dia, não desistência. Se ele voltou atrás depois, se só perguntou ("posso cancelar?") ou se não dá para saber de qual reserva fala, certeza "baixa".
- reserva repetida; pedido da conversa que ficou sem reserva (não aponte como achado: só explique em observacoes).
- CUIDADO com pedidos antigos: a conversa traz pedidos de viagens JÁ FEITAS (listadas em VIAGENS PASSADAS). Mensagem que pediu uma viagem passada não vale para as futuras. Cada reserva futura corresponde ao pedido mais recente antes dela.
- A resposta do cliente vale para o que a equipe perguntou ("Te buscamos aonde?" → embarque). Sugestão da equipe que o cliente negou não vale. "Parada das vans" = ponto retorno. Campestre na Volta = ponto pirapemas; outras cidades do caminho na Volta, e os povoados Palmeiral e Sozinho (entre Cantanhede e Matões do Norte), = ponto cantanhede.

REGRAS DURAS
- Só aponte um achado se a CONVERSA prova o erro. Em "evidencia", copie LITERALMENTE o trecho da conversa (cliente ou equipe) que mostra o valor certo. Sem trecho, não aponte.
- "certeza": "alta" só quando a conversa deixa claro, sem outra leitura possível. Em dúvida, "media". Correção clara que o cliente mandou DEPOIS da reserva ou da confirmação ("ficaremos na rodoviária", "é pra amanhã", "são 3") é "alta".
- Não aponte preço/valor: o sistema recalcula pela tabela. Não aponte o que está certo. Não invente.
- Tudo certo: achados vazio, sem observação e equipe_precisa_agir = false. Não escreva "confere" nem "nenhum erro".
- Responda SEMPRE chamando a ferramenta registrar_revisao.

PONTOS DE EMBARQUE (código = nome):
${ctx.pontos}${ctx.extras ? `\n\n${ctx.extras}` : ""}`;
}

/** Ferramenta do revisor (formato da API). */
export const FERRAMENTA_DA_REVISAO = {
  name: "registrar_revisao",
  description: "Registra o resultado da revisão das reservas do passageiro: os erros achados (com a prova da conversa).",
  input_schema: {
    type: "object",
    properties: {
      achados: {
        type: "array",
        items: {
          type: "object",
          properties: {
            reserva_id: { type: "string" },
            campo: { type: "string", enum: [...CAMPOS_DA_REVISAO] },
            valor_atual: { type: "string" },
            valor_correto: {
              type: "string",
              description: "data AAAA-MM-DD; sentido ida|volta; ponto = código; quantidade = número; demais = texto",
            },
            evidencia: { type: "string", description: "trecho LITERAL da conversa que prova o valor certo" },
            quem_errou: { type: "string", enum: ["bot", "cliente", "equipe", "desconhecido"] },
            certeza: { type: "string", enum: ["alta", "media", "baixa"] },
            explicacao: { type: "string" },
          },
          required: ["reserva_id", "campo", "valor_correto", "evidencia", "certeza"],
        },
      },
      cancelamentos: {
        type: "array",
        description: "reservas de que o CLIENTE desistiu, com qualquer palavra (vazio se nenhuma)",
        items: {
          type: "object",
          properties: {
            reserva_id: { type: "string" },
            evidencia: { type: "string", description: "trecho LITERAL em que o cliente desiste" },
            certeza: { type: "string", enum: ["alta", "media", "baixa"] },
          },
          required: ["reserva_id", "evidencia", "certeza"],
        },
      },
      observacoes: { type: "string", description: "pedido sem reserva ou dúvida que a equipe deve ver" },
      equipe_precisa_agir: {
        type: "boolean",
        description: "true SÓ se a observação pede uma ação da equipe (pedido sem reserva, dúvida que você não resolve). Tudo certo = false.",
      },
    },
    required: ["achados"],
  },
};

/** Assunto da pendência do revisor que põe o passageiro em risco (vai para a faixa vermelha — issue #476). */
export const ASSUNTO_DIA_OU_SENTIDO = "Revisão: dia ou sentido errado";

/**
 * O revisor achou DIA ou SENTIDO errado, com certeza alta, numa viagem de hoje até 7 dias (issue #476)?
 * Esse erro deixa o passageiro fora da lista da viagem: a pendência vai para a faixa vermelha, não
 * para a fila comum (onde uma foi fechada sem corrigir e a passageira não viajou).
 */
export function pendenciaDeDiaOuSentido(
  pendencias: Pick<Achado, "reserva_id" | "campo" | "certeza">[],
  reservas: { id: string; data: string }[],
  hoje: string,
): boolean {
  const limite = new Date(`${hoje}T12:00:00Z`);
  limite.setUTCDate(limite.getUTCDate() + 7);
  const ate = limite.toISOString().slice(0, 10);
  return (pendencias ?? []).some((a) => {
    if ((a.campo !== "data" && a.campo !== "sentido") || a.certeza !== "alta") return false;
    const r = (reservas ?? []).find((x) => x.id === a.reserva_id);
    return !!r && r.data >= hoje && r.data <= ate;
  });
}

// ---------------------------------------------------------------------------
// Desistência do cliente (issue #490): o revisor cancela sozinho quando é claro
// ---------------------------------------------------------------------------

/** O que o modelo apontou como desistência do cliente numa reserva. */
export type PedidoDeCancelamento = { reserva_id: string; evidencia: string; certeza: "alta" | "media" | "baixa" };

export function cancelamentosValidos(bruto: unknown): PedidoDeCancelamento[] {
  const lista = Array.isArray(bruto) ? bruto : [];
  const out: PedidoDeCancelamento[] = [];
  for (const c of lista as Record<string, unknown>[]) {
    const reserva = txt(c?.reserva_id, 60);
    const evidencia = txt(c?.evidencia, 400);
    if (!reserva || !evidencia) continue;
    out.push({ reserva_id: reserva, evidencia, certeza: c.certeza === "alta" || c.certeza === "media" ? c.certeza : "baixa" });
  }
  return out;
}

// Segunda leitura (a lista de frases nunca cobre tudo): outra chamada da IA, só sobre a intenção.
export const INSTRUCOES_DA_CONFIRMACAO = `Você confere se o passageiro de uma van quer mesmo desistir de uma reserva. Julgue a INTENÇÃO pela conversa inteira, qualquer que seja a frase, o erro de escrita ou o áudio transcrito.
Para cada reserva apontada, responda:
- cancelar_tudo: ele não vai viajar nessa reserva (todas as passagens dela) e não voltou atrás.
- cancelar_parte: só algumas das passagens não vão.
- mudar: quer outro dia ou outro horário.
- outro: só perguntou, é condição ou dúvida, fala de outra pessoa ou de outra viagem, voltou atrás, ou não é desistência.
Em dúvida, "outro". Responda chamando a ferramenta registrar_intencao.`;

export const FERRAMENTA_DA_CONFIRMACAO = {
  name: "registrar_intencao",
  description: "Registra a intenção do passageiro para cada reserva apontada.",
  input_schema: {
    type: "object",
    properties: {
      intencoes: {
        type: "array",
        items: {
          type: "object",
          properties: {
            reserva_id: { type: "string" },
            intencao: { type: "string", enum: ["cancelar_tudo", "cancelar_parte", "mudar", "outro"] },
          },
          required: ["reserva_id", "intencao"],
        },
      },
    },
    required: ["intencoes"],
  },
};

/** Reservas em que a segunda leitura confirmou a desistência de tudo. */
export function desistenciasConfirmadas(entrada: Record<string, unknown> | null): string[] {
  const lista = Array.isArray(entrada?.intencoes) ? entrada.intencoes as Record<string, unknown>[] : [];
  return lista.filter((i) => i?.intencao === "cancelar_tudo").map((i) => String(i.reserva_id));
}

const RE_DESISTENCIA =
  / (desmarc\w*|cancel\w*|desist\w*|nao vou (mais|poder|conseguir|viajar|precisar|ir)|nao (preciso|precisarei|irei|viajo|viajarei) mais|nao vai (dar|mais)|tira (meu nome|minha passagem|minha vaga|a minha)|pode tirar|libera (a|minha) vaga) /;
/** "Não dá pra ir" só desiste quando a oração TERMINA no verbo ("não dá pra ir cedo" quer outro horário). */
const RE_NAO_DA_PRA_IR =
  /^ nao (tem como|da (pra|para)|poderei|consigo|conseguirei) (eu )?(ir|viajar)( (mais|nao|mesmo|amanha|hoje|segunda|terca|quarta|quinta|sexta|sabado|domingo|dia \d+))* $/;
/** "Despachar" a viagem é desistir (issue #548) — só com a viagem como objeto; despachar encomenda não é. */
const RE_DESPACHO =
  / (despach\w* (a |minha |essa |o |meu )?(viagem|passagem|vaga|reserva|lugar|agendamento)|(viagem|passagem|vaga|reserva|amanha|hoje) (\w+ ){0,2}(ta|esta|fica) despachad\w*) /;
const RE_CARGA = / (encomendas?|mercadorias?|caixas?|pacotes?|volumes?|bagagens?|sacos?) /;
const dizQueDesiste = (texto: string) => {
  const n = ` ${normalizarTexto(texto)} `;
  const oracoes = (texto.match(/[^.!?,;\n]+/g) ?? []).map((o) => ` ${normalizarTexto(o)} `.replace(/^ (\w+ ){0,8}?(?=nao )/, " "));
  return RE_DESISTENCIA.test(n) || oracoes.some((o) => RE_NAO_DA_PRA_IR.test(o)) || (RE_DESPACHO.test(n) && !RE_CARGA.test(n));
};
/** A oração da desistência termina em "?" ("posso cancelar?", "não tem como eu ir mais cedo?"). */
function desistenciaPerguntada(texto: string): boolean {
  const oracoes = texto.replace(TAG_FINAL, "$1.").match(/[^.!?\n]+[.!?\n]*/g) ?? [];
  return oracoes.some((o) => o.includes("?") && dizQueDesiste(o));
}
const RE_VOLTOU_ATRAS =
  / (vou sim|vou mesmo|ainda vou|mudei de ideia|(quero|vou querer) (remarcar|marcar|agendar|reservar|a passagem|uma passagem|a vaga)|remarc\w*|(agend|marc|reserv)\w* de novo|deixa (marcad|agendad|reservad)\w*|nao cancel\w*|nao desmarc\w*) /;
/** Mudar de dia não é desistir: "desmarca segunda e marca pra quarta", "passa pra terça", "adiar". */
const RE_MUDANCA =
  / (remarc\w*|marc(a|ar|ando)|agend(a|ar|e)|reservar|adi(a|ar|e|ando)|trocar?|troca|mud(a|ar|e|ando)|passa(r)? (pra|para)|outro dia|outra data|no lugar) /;
/** Pergunta sem interrogação: "tem como desmarcar", "posso cancelar". */
const RE_PERGUNTA = /(?<!nao) (tem como|teria como|posso|podemos|da pra|da para|daria|sera que|consigo|queria saber|e se) /;
/** Quem não vai é outra pessoa: "a menina que ia comigo não vai mais". */
const RE_TERCEIRO =
  / (comigo|ele|ela|eles|elas|menin[oa]s?|rapaz|moc[oa]|amig[oa]s?|mae|pai|filh[oa]s?|espos[oa]|marido|mulher|irma|irmao|sobrinh[oa]s?|net[oa]s?|prim[oa]s?|ti[oa]|avo) (\w+ ){0,6}(nao (vai|vao|ira|irao|pode|podera|quer)|desist\w*|cancel\w*|desmarc\w*) /;
/** Desistência da reserva inteira quando ela tem mais de uma passagem. */
const RE_TODAS = / (todas|todos|toda|tudo|nossas? (passage(?:m|ns)|vagas?|viagem|reserva)|minhas (passagens|vagas)|as passagens|as vagas|ninguem (vai|mais)|nao vamos|ambas|ambos|(as|os|das|dos) (duas|dois|tres)(?! hora)|(as|das) \d+ (passagens|vagas)) /;
/** Quem não vai é alguém pelo nome: "a Maria não vai mais" (eu/a gente seria "vou"/"vamos"). */
const RE_TERCEIRO_PELO_NOME = / (?!(?:gente|eu|entao|ja|e|mas|ai|hoje|amanha|que) )\w+ (tambem )?nao (vai|ira) (mais|viajar|poder|conseguir|ir) /;
/** Condição, incerteza ou futuro distante não é desistência: "se chover não vou", "acho que não vou poder". */
const RE_CONDICAO = / (se|caso) (for|nao|chover|der|tiver|estiver|eu|ele|ela|precisar|acontecer|conseguir|puder|quiser|houver) /;
const RE_INCERTEZA = / (acho que|acredito que|talvez|pode ser que|possivelmente|provavelmente|capaz de|nao sei se|pensando em) /;
const RE_FUTURO_DISTANTE = / (mes que vem|proximo mes|semana que vem|proxima semana|ano que vem) /;
/** Depois da desistência, só "ok"/"obrigado" não muda nada; qualquer outra fala pode ser retomada. */
const RE_SO_OK = /^ ((ok|okay|obrigad[oa]|obg|blz|beleza|ta bom|ta|valeu|certo|isso|amem|deus abencoe)( \w+)?)? $/;
/** Só cortesia depois da desistência ("Por favor", "Vai desculpando aí amigo", "Desde já eu agradeço"): não é retomada. */
const RE_CORTESIA =
  /^ ((ok|okay|obrigad[oa]|obg|blz|beleza|ta|bom|certo|isso|amem|deus|abencoe|por|favor|pfv|pf|desculp\w*|perdao|agradec\w*|grat[oa]|desde|ja|eu|vai|ai|viu|amig[oa]|moc[oa]|irmao|muito|qualquer|coisa|boa|dia|tarde|noite|tudo|bem) )+$/;
/** "Não vou mais de manhã, só à tarde": troca de horário, não desistência. */
const RE_TROCA_DE_HORARIO = / nao vou (mais )?(de manha|pela manha|a tarde|de tarde|a noite|de noite|cedo|nesse horario)| so (a|de|pela|no) (tarde|manha|noite|horario) /;
/** "Pode despachar" sozinho, respondendo à pergunta da equipe sobre a viagem, é desistência (simulação 29/11). */
const RE_PODE_DESPACHAR = /^ (sim |ok |pode sim |)?pode despachar( sim)? $/;
const RE_PERGUNTA_DA_VIAGEM = / (viagem|passage\w*|vaga|reserva|ida|volta|vai|vem|embarc\w*|confirm\w*|amanha|hoje) /;
function despachoRespondido(fala: FalaDaRevisao, falas: FalaDaRevisao[]): boolean {
  if (RE_CARGA.test(` ${normalizarTexto(fala.texto)} `)) return false;
  const oracoes = (fala.texto.match(/[^.!?,;\n]+/g) ?? []).map((o) => ` ${normalizarTexto(o)} `);
  if (!oracoes.some((o) => RE_PODE_DESPACHAR.test(o))) return false;
  const antes = falas.filter((f) => Date.parse(f.em) < Date.parse(fala.em)).sort((a, b) => b.em.localeCompare(a.em))[0];
  return antes?.quem === "equipe" && antes.texto.includes("?") && RE_PERGUNTA_DA_VIAGEM.test(` ${normalizarTexto(antes.texto)} `);
}
const SEMANA = ["domingo", "segunda", "terca", "quarta", "quinta", "sexta", "sabado"];

/**
 * A frase da desistência diz QUAL reserva ("a ida", "a de segunda", "dia 23")? Devolve as reservas
 * que combinam com o que ela cita; sem citar nada, todas.
 */
export function reservasCitadas<T extends { id: string; data: string; direcao: "ida" | "volta" }>(
  evidencia: string,
  reservas: T[],
  /** quando a frase foi escrita: "hoje" e "amanhã" contam desse dia (em São Luís) */
  em?: string,
): T[] {
  const n = ` ${normalizarTexto(evidencia)} `;
  let candidatas = reservas;
  const ida = / (ida|de ida) /.test(n);
  const volta = / (volta|de volta) /.test(n);
  if (ida !== volta) candidatas = candidatas.filter((r) => r.direcao === (ida ? "ida" : "volta"));
  // "não vou mais hoje" depois que a de hoje saiu não é a reserva de sexta
  const relativo = / (hoje|hj) /.test(n) ? 0 : / (amanha|amnh|amanhã) /.test(n) ? 1 : null;
  if (relativo !== null && em && Number.isFinite(Date.parse(em))) {
    // São Luís é UTC-3 o ano todo
    const citado = new Date(Date.parse(em) - 3 * 3600_000 + relativo * 86400_000).toISOString().slice(0, 10);
    candidatas = candidatas.filter((r) => r.data === citado);
  }
  const dia = SEMANA.findIndex((d) => n.includes(` ${d} `));
  if (dia >= 0) candidatas = candidatas.filter((r) => new Date(`${r.data}T12:00:00Z`).getUTCDay() === dia);
  const ddmm = n.match(/ (\d{1,2}) (\d{1,2}) /);
  const diaDoMes = n.match(/ dia (\d{1,2}) /);
  const numero = ddmm ? Number(ddmm[1]) : diaDoMes ? Number(diaDoMes[1]) : null;
  if (numero) candidatas = candidatas.filter((r) => Number(r.data.slice(8, 10)) === numero);
  return candidatas;
}

/**
 * Decide o que fazer com cada desistência apontada (issue #490). Cancela sozinho só quando TUDO vale:
 * a frase é do CLIENTE, está na conversa, foi escrita DEPOIS da reserva, diz que desiste (desmarcar,
 * cancelar, não vou mais…), com certeza alta; a reserva é a única que a frase pode querer dizer; ele
 * não voltou atrás depois e a equipe não marcou "Agendado/Atualizado ☑️" nem mexeu na reserva depois; não
 * é pergunta, mudança de dia, só uma de várias passagens nem encomenda; e a reserva não foi paga
 * (reembolso é com a equipe). Com o "Atualizado ☑️" da equipe, certeza média basta. O resto com
 * prova na conversa vira pendência; sem prova, é descartado.
 */
export function decidirCancelamentos(
  pedidos: PedidoDeCancelamento[],
  ctx: {
    reservas: ReservaRevisada[];
    conversa: string;
    falas: FalaDaRevisao[];
    pagas?: string[];
    /** reservas em que a segunda leitura da IA confirmou a desistência */
    confirmadas?: string[];
    confirmadoPelaEquipe?: boolean;
    /** por reserva, a última vez que uma PESSOA mexeu nela: o que ela fez depois da frase vence (issue #389) */
    mexidaPelaEquipe?: Record<string, string>;
  },
): { cancelar: { reserva_id: string; evidencia: string }[]; pendencias: string[] } {
  const cancelar: { reserva_id: string; evidencia: string }[] = [];
  const pendencias: string[] = [];
  const vistos = new Set<string>();
  for (const p of pedidos ?? []) {
    if (vistos.has(p.reserva_id)) continue;
    vistos.add(p.reserva_id);
    const r = ctx.reservas.find((x) => x.id === p.reserva_id);
    if (!r) continue;
    // frase do modelo fora da conversa: não vale, mas a fala real do cliente ainda pode valer (#556)
    const naConversa = evidenciaNaConversa(p.evidencia, ctx.conversa);
    let falaDele: FalaDaRevisao | undefined;
    let motivo: string | null = "a frase não está na conversa";
    if (naConversa) {
      const parte = partesDaEvidencia(p.evidencia).at(-1) ?? "";
      falaDele = [...ctx.falas]
        .filter((f) => f.quem === "cliente" && ` ${normalizarTexto(f.texto)} `.includes(parte))
        .sort((a, b) => b.em.localeCompare(a.em))[0];
      motivo = falaDele ? travaDaDesistencia(falaDele, r, p, ctx, !!ctx.confirmadas?.includes(r.id)) : "a frase não é do cliente";
      if (!motivo) {
        cancelar.push({ reserva_id: r.id, evidencia: p.evidencia });
        continue;
      }
    }
    // a frase do modelo falhou: vale a fala do cliente mais recente, depois da reserva, que passe em TODAS as travas (#548)
    const outra = ctx.falas
      .filter((f) => f.quem === "cliente" && f !== falaDele && Date.parse(f.em) > Date.parse(r.criada_em))
      .sort((a, b) => b.em.localeCompare(a.em))
      .find((f) => !travaDaDesistencia(f, r, p, ctx));
    if (outra) cancelar.push({ reserva_id: r.id, evidencia: outra.texto });
    else if (naConversa) {
      const quando = `${r.direcao === "ida" ? "Ida" : "Volta"} ${r.data.split("-").reverse().slice(0, 2).join("/")}`;
      pendencias.push(`O cliente parece ter desistido da ${quando}: "${p.evidencia}" — ${motivo}. Confira e cancele pela Agenda.`);
    }
  }
  return { cancelar, pendencias };
}

/** A primeira trava em que a fala do cliente falha para cancelar a reserva sozinho; null = pode cancelar. */
function travaDaDesistencia(
  fala: FalaDaRevisao,
  r: ReservaRevisada,
  p: PedidoDeCancelamento,
  ctx: Parameters<typeof decidirCancelamentos>[1],
  /** a IA confirmou a intenção: dispensa a lista de frases (só vale para a fala que o modelo citou) */
  confirmada = false,
): string | null {
  const n = ` ${normalizarTexto(fala.texto)} `;
  if (!(Date.parse(fala.em) > Date.parse(r.criada_em))) return "a frase é de antes da reserva";
  if (!confirmada && !dizQueDesiste(fala.texto) && !despachoRespondido(fala, ctx.falas)) return "a frase não diz que ele desiste";
  if (desistenciaPerguntada(fala.texto) || RE_PERGUNTA.test(n)) return "é uma pergunta";
  if (RE_MUDANCA.test(n)) return "parece mudança de dia, não desistência";
  if (RE_TROCA_DE_HORARIO.test(n)) return "parece troca de horário, não desistência";
  if (RE_TERCEIRO.test(n) || RE_TERCEIRO_PELO_NOME.test(n)) return "parece que quem não vai é outra pessoa";
  if (RE_CONDICAO.test(n)) return "é uma condição, não desistência";
  if (RE_INCERTEZA.test(n)) return "ele não tem certeza";
  if (RE_FUTURO_DISTANTE.test(n)) return "fala de data distante";
  if (r.quantidade > 1 && !confirmada && !RE_TODAS.test(n)) return `a reserva tem ${r.quantidade} passagens e a frase não diz que são todas`;
  if (r.tipo === "encomenda") return "é encomenda";
  const mexida = ctx.mexidaPelaEquipe?.[r.id];
  if (mexida && Date.parse(mexida) > Date.parse(fala.em)) return "a equipe mexeu na reserva depois";
  if (!(p.certeza === "alta" || ((confirmada || ctx.confirmadoPelaEquipe) && p.certeza === "media"))) return `certeza ${p.certeza}`;
  const depois = ctx.falas.filter((f) => Date.parse(f.em) > Date.parse(fala.em));
  const voltou = (f: FalaDaRevisao) => {
    const m = ` ${normalizarTexto(f.texto)} `;
    // outra fala de desistência depois não é retomada; o resto (além de "ok"/"obrigado") pode ser
    return RE_VOLTOU_ATRAS.test(m) || (!confirmada && !RE_SO_OK.test(m) && !RE_CORTESIA.test(m) && !dizQueDesiste(f.texto));
  };
  if (depois.some((f) => f.quem === "cliente" && voltou(f))) {
    return "depois ele parece ter voltado atrás";
  }
  if (!ctx.confirmadoPelaEquipe && depois.some((f) => f.quem === "equipe" && (ehMarcaDeAgendado(f.texto) || ehMarcaDeCorrecao(f.texto)))) {
    return "a equipe marcou a conversa depois";
  }
  if ((ctx.pagas ?? []).includes(r.id)) return "a reserva está paga (ver reembolso)";
  // "pode despachar, segunda eu ligo": o resto da frase não diz a viagem — vale só se houver UMA reserva
  const citadas = dizQueDesiste(fala.texto) || confirmada ? reservasCitadas(fala.texto, ctx.reservas, fala.em) : ctx.reservas;
  if (citadas.length !== 1 || citadas[0].id !== r.id) return "a frase não aponta só para esta reserva";
  return null;
}

/** "Cancelei a passagem da Volta de segunda (23/11), como você pediu…" — nunca valor. */
export function mensagemDeCancelamento(
  reservas: { data: string; direcao: "ida" | "volta"; tipo: "passagem" | "encomenda"; quantidade: number }[],
  ctx: { hoje: string; nome?: string | null },
): string | null {
  if (!reservas.length) return null;
  const quando = (data: string) => {
    const ddmm = `${data.slice(8, 10)}/${data.slice(5, 7)}`;
    const amanha = new Date(`${ctx.hoje}T12:00:00Z`);
    amanha.setUTCDate(amanha.getUTCDate() + 1);
    if (data === ctx.hoje) return `de hoje (${ddmm})`;
    if (data === amanha.toISOString().slice(0, 10)) return `de amanhã (${ddmm})`;
    const dia = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"][new Date(`${data}T12:00:00Z`).getUTCDay()];
    return `de ${dia} (${ddmm})`;
  };
  const itens = reservas.map((r) => {
    const o = r.tipo === "encomenda" ? "a encomenda" : r.quantidade > 1 ? `as ${r.quantidade} passagens` : "a passagem";
    return `${o} da ${r.direcao === "ida" ? "Ida" : "Volta"} ${quando(r.data)}`;
  });
  const lista = itens.length === 1 ? itens[0] : `${itens.slice(0, -1).join(", ")} e ${itens.at(-1)}`;
  const primeiro = String(ctx.nome ?? "").trim().split(/\s+/)[0];
  return `${primeiro ? `${primeiro}, c` : "C"}ancelei ${lista}, como você pediu. Se foi engano ou quiser remarcar, é só responder aqui.`;
}

/**
 * Triagem do revisor (issue #566): um modelo barato lê primeiro; se não achou nada a corrigir,
 * cancelar nem pendência, a revisão fecha ali. Qualquer sinal (ou resposta sem a ferramenta)
 * vai para o modelo capaz, que decide. O barato nunca aplica nada sozinho.
 */
export function triagemLimpa(entrada: Record<string, unknown> | null): boolean {
  if (!entrada) return false;
  if (entrada.equipe_precisa_agir === true) return false;
  return achadosValidos(entrada.achados).length === 0 && cancelamentosValidos(entrada.cancelamentos).length === 0;
}

/**
 * Pode começar pela triagem barata? Não quando a equipe marcou "Atualizado ☑️" nem quando o cliente
 * fala em desistir: esses vão direto ao modelo capaz (issue #566).
 */
export function podeTriar(falas: FalaDaRevisao[], equipeConfirmou: boolean): boolean {
  if (equipeConfirmou) return false;
  return !falas.some((f) => f.quem !== "equipe" && dizQueDesiste(f.texto));
}
