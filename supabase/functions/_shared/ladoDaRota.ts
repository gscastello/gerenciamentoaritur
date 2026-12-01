// supabase/functions/_shared/ladoDaRota.ts
//
// O LUGAR DIZ O SENTIDO (dono, 15/11 — issue #426) — regras PURAS, sem rede, para TODOS os
// atendimentos (Agendado, revisor, bot atendente, Assistente):
//   - embarque em São Luís (Retorno das Vans, Rodoviária, aeroporto, trecho da BR, bairro) só existe na Ida;
//   - embarque em Pirapemas/Cantanhede ou numa cidade do caminho, saindo para São Luís, só na Volta;
//   - o desembarque, o contrário.
// Entre duas cidades do interior vale a ordem das paradas (de Cantanhede pra Pirapemas é Ida).
// Embarque/desembarque que não combinam com o sentido nunca são lançados calados.

import { normalizarTexto, povoadoDoCaminho, semLogradouros } from "./grafia.ts";
import { ORDEM_DA_IDA, pontoEscrito, sentidoDoTrecho } from "./pedidoDoCliente.ts";

export type Lado = "sao_luis" | "interior";
type Parada = (typeof ORDEM_DA_IDA)[number];

const PARADAS_DO_INTERIOR: [RegExp, Parada][] = [
  [/ (pirapemas|pirapema) /, "pirapemas"],
  [/ (cantanhede|catanhede|cantanhed) /, "cantanhede"],
  [/ campestre /, "campestre"],
  [/ matoes /, "matoes"],
  [/ miranda /, "miranda"],
  [/ entroncamento /, "entroncamento"],
  [/ santa rita /, "santa rita"],
  [/ bacabeira /, "bacabeira"],
];
/** "Residencial Pirapemas" (São Luís), "Vila Miranda": nome de lugar, não a cidade */
const ANTES_DE_NOME = / (residencial|conjunto|condominio|vila|loteamento|bairro|jardim|parque) $/;
/** bairros de uma palavra que existem em todo lugar */
const BAIRROS_GENERICOS = new Set(["centro", "vila", "bairro", "cidade", "alto", "conjunto", "residencial"]);

/** As paradas do interior escritas no texto (fora de nome de rua e de residencial). */
function paradasNoTexto(texto: string | null | undefined): Set<Parada> {
  const t = ` ${normalizarTexto(semLogradouros(texto))} `;
  const achadas = new Set<Parada>();
  for (const [re, parada] of PARADAS_DO_INTERIOR) {
    const m = t.match(re);
    if (!m) continue;
    const antes = ` ${t.slice(0, m.index! + 1).trim()} `;
    if (ANTES_DE_NOME.test(antes)) continue;
    achadas.add(parada);
  }
  const povoado = povoadoDoCaminho(texto, true);
  if (povoado) achadas.add(povoado.chave);
  return achadas;
}

/** A parada do interior escrita no texto; null = nenhuma ou mais de uma. */
export function paradaDoInterior(texto: string | null | undefined): Parada | null {
  const achadas = paradasNoTexto(texto);
  return achadas.size === 1 ? [...achadas][0] : null;
}

/**
 * De que lado da rota é o lugar escrito: São Luís ou interior. null = não dá para dizer (nada
 * reconhecido, ou sinais dos dois lados). Só pelo texto; a base de lugares entra em `ladoPelaBase`.
 */
export function ladoEscrito(
  texto: string | null | undefined,
  ctx: { bairros?: { neighborhood: string }[]; locaisDeOutros?: string[] } = {},
): Lado | null {
  if (!texto || !String(texto).trim()) return null;
  const t = ` ${normalizarTexto(semLogradouros(texto))} `;
  const interior = paradasNoTexto(texto).size > 0;
  // "rodoviária" escrita não decide: Cantanhede e Miranda também têm (o ponto Rodoviária da Ida vem pelo código)
  let saoLuis = / (sao luis|slz|s luis|sao luiz|aeroporto|retorno) /.test(t);
  if (!saoLuis && ctx.locaisDeOutros?.length) {
    saoLuis = ctx.locaisDeOutros.some((l) => {
      const n = normalizarTexto(l);
      return n.length >= 3 && t.includes(` ${n} `);
    });
  }
  if (!saoLuis && ctx.bairros?.length) {
    saoLuis = ctx.bairros.some((b) => {
      const n = normalizarTexto(b.neighborhood);
      if (!n || BAIRROS_GENERICOS.has(n)) return false;
      // "Estrada da Maioba", "Cohab Anil" são bairros: compara com o texto inteiro, com logradouro
      if (n.split(" ").length >= 2) return ` ${normalizarTexto(texto)} `.includes(` ${n} `);
      return n.length >= 5 && t.trim() === n; // uma palavra só: o texto inteiro é o bairro
    });
  }
  if (saoLuis === interior) return null;
  return saoLuis ? "sao_luis" : "interior";
}

/** O que a base de lugares diz (cidade_lugares forte = interior; memória de São Luís = São Luís). */
export function ladoPelaBase(p: { interiorForte: boolean; saoLuisNaMemoria: boolean }): Lado | null {
  if (p.interiorForte === p.saoLuisNaMemoria) return null;
  return p.interiorForte ? "interior" : "sao_luis";
}

export type ViagemParaConferir = {
  direction: string;
  route_point_code?: string | null;
  pickup_detail?: string | null;
  pickup_neighborhood?: string | null;
  dropoff_location?: string | null;
  type?: string | null;
};

const PONTOS_DE_SAO_LUIS = new Set(["busca", "rodoviaria", "retorno"]);
const PONTOS_DO_INTERIOR = new Set(["pirapemas", "cantanhede"]);

/**
 * Embarque e desembarque combinam com o sentido? Devolve o motivo do que NÃO combina (para a
 * pendência / a pergunta ao passageiro), ou null. `ladoDoEmbarque`/`ladoDoDesembarque` podem vir
 * já resolvidos pela base de lugares; senão sai do texto.
 */
export function lugaresContraOSentido(
  r: ViagemParaConferir,
  ctx: {
    bairros?: { neighborhood: string }[];
    locaisDeOutros?: string[];
    ladoDoEmbarque?: Lado | null;
    ladoDoDesembarque?: Lado | null;
  } = {},
): string | null {
  // encomenda segue a mesma regra (issue #545): na Volta coleta no interior e entrega em São Luís; na Ida, o inverso
  // Para TRAVAR só valem sinais fortes (Retorno, aeroporto, BR, "São Luís", nome da cidade): nome de
  // bairro de São Luís também existe no interior ("Bairro São Francisco", em Pirapemas) — issue #426
  const fortes = { locaisDeOutros: ctx.locaisDeOutros };
  const ponto = String(r.route_point_code ?? "");
  const textoEmbarque = [r.pickup_detail, r.direction === "ida" ? r.pickup_neighborhood : null].filter(Boolean).join(", ");
  // o ponto já diz o lado: busca/rodoviária/retorno = São Luís; pirapemas/cantanhede = interior
  const ladoDoPonto: Lado | null = PONTOS_DE_SAO_LUIS.has(ponto) ? "sao_luis" : PONTOS_DO_INTERIOR.has(ponto) ? "interior" : null;
  // o bairro da tabela (Ida) é um sinal à parte: "Pirâmide" + "Cantanhede" no texto = os dois lados, não decide
  const ladoDoBairro = r.direction === "ida" && r.pickup_neighborhood ? ladoEscrito(r.pickup_neighborhood, ctx) : null;
  const ladoDoTexto = ladoEscrito(r.pickup_detail, fortes);
  const embarque = ctx.ladoDoEmbarque ??
    (ladoDoBairro && ladoDoTexto && ladoDoBairro !== ladoDoTexto ? null : ladoDoTexto ?? ladoDoBairro);
  const desembarque = ctx.ladoDoDesembarque ?? ladoEscrito(r.dropoff_location, fortes);
  const deOnde = paradaDoInterior(textoEmbarque) ?? (PONTOS_DO_INTERIOR.has(ponto) ? (ponto as Parada) : null);
  const paraOnde = paradaDoInterior(r.dropoff_location);

  if (r.direction === "ida") {
    if (ladoDoPonto === "interior") return `o ponto ${ponto} é embarque da Volta, e a reserva está na Ida`;
    if (embarque === "interior") {
      // Ida que sobe no interior só vale indo mais adiante na rota (Cantanhede → Pirapemas) — nunca
      // com o ponto "busca": buscar em casa é em São Luís
      if (ponto !== "busca" && deOnde && paraOnde && sentidoDoTrecho(deOnde, paraOnde) === "ida") return null;
      return `o embarque (${textoEmbarque}) é no interior, e na Ida o passageiro embarca em São Luís`;
    }
    if (desembarque === "sao_luis") return `o desembarque (${r.dropoff_location}) é em São Luís, e na Ida o passageiro desce no interior`;
    return null;
  }
  if (r.direction === "volta") {
    if (ladoDoPonto === "sao_luis") return `o ponto ${ponto} é embarque da Ida (São Luís), e a reserva está na Volta`;
    if (embarque === "sao_luis") return `o embarque (${textoEmbarque}) é em São Luís, e na Volta o passageiro embarca no interior`;
    if (desembarque === "interior") {
      // Volta que desce no interior só vale voltando na rota (Pirapemas → Cantanhede/Miranda)
      if (deOnde && paraOnde && sentidoDoTrecho(deOnde, paraOnde) === "volta") return null;
      return `o desembarque (${r.dropoff_location}) é no interior, e na Volta o passageiro desce em São Luís`;
    }
    return null;
  }
  return null;
}

// rua/travessa/avenida/quadra… com número, bloco ou apartamento: endereço de casa
// bloco/ap em qualquer posição ("…, bloco 01 - Ap 101") também é casa (simulação 29/11)
const RE_CASA =
  / (?:(?:rua|r|travessa|trav|tv|avenida|av|estrada|estr|rodovia|rod|quadra|qd|conjunto|cj|residencial|condominio) (?:[a-z0-9]+ ){0,6}?(?:\d+|bloco|bl|apto?|apartamento)|(?:bloco|bl|apto?|apartamento) [a-z]?\d+) /;
const RE_FALA_DE_DESCER = / (desco|desce|descer|deixa|deixar|deixe|desembarc\w*|destino|fico|ficar|chegada|chegar) /;

/** O local de Outros (BR) escrito como "retorno <local>" ("retorno do Maracanã"), ou undefined. */
function retornoDeOutros(ns: string[], locaisDeOutros: string[]): string | undefined {
  return locaisDeOutros.find((l) => {
    const n = normalizarTexto(l);
    return n.length >= 3 && ns.some((t) => new RegExp(` retorno (?:d[aeo] |no |na |em )?${n} `).test(t));
  });
}

/**
 * Ida com ponto Rodoviária/Retorno (issue #545): o cliente escreveu um endereço de casa em São Luís (rua +
 * número/bloco/ap) e não disse o ponto → barra. "Retorno do Maracanã" (local de Outros, na BR) não é o ponto
 * Retorno → barra. Devolve o motivo ou null.
 */
export function pontoFixoContraOEndereco(
  r: { direction: string; route_point_code?: string | null },
  textosDoCliente: string[],
  locaisDeOutros: string[],
): string | null {
  const ponto = String(r.route_point_code ?? "");
  if (r.direction !== "ida" || (ponto !== "rodoviaria" && ponto !== "retorno")) return null;
  const ns = textosDoCliente.map((t) => ` ${normalizarTexto(t)} `);
  if (ponto === "retorno") {
    const local = retornoDeOutros(ns, locaisDeOutros);
    if (local) return `"retorno ${local}" é o local da BR (Outros), não o ponto Retorno`;
  }
  // o endereço do interior (ou de onde desce) é o desembarque da Ida, não conta
  const iCasa = textosDoCliente.findLastIndex((t, i) => RE_CASA.test(ns[i]) && !RE_FALA_DE_DESCER.test(ns[i]) && !paradasNoTexto(t).size);
  if (iCasa < 0) return null;
  // o ponto só vale dito na fala do endereço ou depois: "ele tá na rodoviária" dias antes não decide (issue #556)
  if (pontoEscrito(textosDoCliente.slice(iCasa), [ponto]) === ponto) return null;
  const casa = textosDoCliente[iCasa];
  return `o cliente escreveu o endereço de casa ("${casa.slice(0, 80)}") e a reserva ficou no ponto ${ponto}`;
}

// o embarque é SÓ o nome de um ponto fixo ("Retorno das Vans", "Rodoviária", "no retorno, São Luís")
const RE_SO_PONTO_FIXO = /^(?:(?:no|na|o|a|em) )?(?:retorno(?: das vans)?|rodoviaria)(?: (?:de )?(?:sao luis|slz))?$/;

/**
 * Busca em casa com o embarque igual a um ponto fixo (simulação 29/11): "busca" em "Retorno das Vans" é o
 * ponto Retorno (ou Rodoviária), não casa. Barra. Devolve o motivo ou null.
 */
export function buscaNoPontoFixo(r: { route_point_code?: string | null; pickup_detail?: string | null; pickup_neighborhood?: string | null }): string | null {
  if (r.route_point_code !== "busca") return null;
  const embarque = [r.pickup_detail, r.pickup_neighborhood].map((t) => normalizarTexto(t)).find((t) => RE_SO_PONTO_FIXO.test(t) || / retorno das vans /.test(` ${t} `));
  return embarque ? `o embarque ("${embarque}") é um ponto fixo, e a reserva ficou como busca em casa` : null;
}

/**
 * Ida com busca em casa sem endereço (issue #556): sem bairro e o embarque vazio, "a confirmar" ou "unknown"
 * → barra. Devolve o motivo ou null.
 */
export function buscaSemEndereco(r: {
  direction: string;
  route_point_code?: string | null;
  pickup_detail?: string | null;
  pickup_neighborhood?: string | null;
}): string | null {
  if (r.direction !== "ida" || r.route_point_code !== "busca" || String(r.pickup_neighborhood ?? "").trim()) return null;
  const embarque = normalizarTexto(String(r.pickup_detail ?? "").replace(/[<>]/g, " ")).trim();
  // "Endereço a confirmar" é o que o leitor escreve quando não há endereço (simulação 29/11)
  return !embarque || /^(?:endereco )?a confirmar$/.test(embarque) || embarque === "unknown"
    ? "busca em casa sem bairro nem endereço de embarque"
    : null;
}

/**
 * O ponto certo quando a conversa prova (issue #556), ou null:
 *  - "busca" com o embarque igual a um ponto fixo, e o cliente escreveu esse ponto → o ponto fixo;
 *  - "retorno <local de Outros>" lido como ponto Retorno → Outros, "BR - <local>".
 */
export function pontoCorrigidoPorProva(
  r: { route_point_code?: string | null; pickup_detail?: string | null; pickup_neighborhood?: string | null },
  textosDoCliente: string[],
  locaisDeOutros: string[],
): { route_point_code: string; pickup_detail: string } | null {
  // "Outros" com o embarque "Retorno das Vans"/"Rodoviária" e o cliente dizendo o ponto também é o ponto fixo,
  // menos o "retorno do <local da BR>" (issue #591: "ela vai encontrar vocês no retorno" virou Outros)
  const outroNoPontoFixo = r.route_point_code === "outro" && !!buscaNoPontoFixo({ ...r, route_point_code: "busca" }) &&
    !retornoDeOutros(textosDoCliente.map((t) => ` ${normalizarTexto(t)} `), locaisDeOutros);
  if ((r.route_point_code === "busca" && buscaNoPontoFixo(r)) || outroNoPontoFixo) {
    const embarque = ` ${normalizarTexto([r.pickup_detail, r.pickup_neighborhood].filter(Boolean).join(" "))} `;
    const ponto = / rodoviaria /.test(embarque) ? "rodoviaria" : "retorno";
    if (pontoEscrito(textosDoCliente, [ponto]) !== ponto) return null;
    return { route_point_code: ponto, pickup_detail: ponto === "rodoviaria" ? "Rodoviária" : "Retorno das Vans" };
  }
  if (r.route_point_code === "retorno") {
    const local = retornoDeOutros(textosDoCliente.map((t) => ` ${normalizarTexto(t)} `), locaisDeOutros);
    if (local) return { route_point_code: "outro", pickup_detail: `BR - ${local}` };
  }
  return null;
}

/** A linha de raciocínio, para os prompts (leitor, atendente, revisor, Assistente). */
export const REGRA_DO_LUGAR =
  "O LUGAR DIZ O SENTIDO: embarque em São Luís (Retorno das Vans, Rodoviária, aeroporto, trecho da BR, qualquer bairro de São Luís) só existe na IDA; embarque em Pirapemas, Cantanhede ou numa cidade do caminho, indo para São Luís, só na VOLTA. O desembarque é o contrário (Ida desce no interior; Volta desce em São Luís). Entre duas cidades do interior vale a ordem das paradas (de Cantanhede pra Pirapemas é Ida). Se o embarque ou o desembarque que o cliente disse não combinam com o sentido, NÃO marque: pergunte ao cliente.";

/** Lugares de um ônibus: abaixo disso é van, e na van ninguém viaja em pé. */
const LUGARES_DE_ONIBUS = 25;

/**
 * Trechos curtos da Volta (dono, 24/11 — issue #530): de Pirapemas até Cantanhede é sempre extra (não ocupa
 * vaga); em pé, só no ônibus, de Pirapemas até Cantanhede e de Pirapemas ou Cantanhede até Matões ou Miranda.
 */
export function trechoCurto(
  v: { direction: string; route_point_code: string | null; pickup_detail?: string | null; dropoff_location?: string | null },
  capacidade: number | null,
): { extra: boolean; emPe: boolean } {
  const ponto = v.route_point_code;
  if (v.direction !== "volta" || (ponto !== "pirapemas" && ponto !== "cantanhede")) return { extra: false, emPe: false };
  const de = paradaDoInterior(v.pickup_detail) ?? (ponto as Parada);
  const para = paradaDoInterior(v.dropoff_location);
  const extra = ponto === "pirapemas" && para === "cantanhede";
  const trechoEmPe = extra || ((de === "pirapemas" || de === "cantanhede") && (para === "matoes" || para === "miranda"));
  return { extra, emPe: trechoEmPe && (capacidade ?? 0) >= LUGARES_DE_ONIBUS };
}

/** Passageiros em pé no ônibus, no máximo (dono, 25/11). */
const MAXIMO_EM_PE = 5;

/** Cabe mais gente em pé? `foraDasVagas`: extras e em pé já confirmados naquela viagem. */
export function cabeEmPe(foraDasVagas: number, quantidade: number): boolean {
  return foraDasVagas + quantidade <= MAXIMO_EM_PE;
}
