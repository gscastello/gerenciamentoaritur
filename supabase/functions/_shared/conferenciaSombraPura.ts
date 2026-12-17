// Conferências em SOMBRA do leitor do Agendado (issue #638). PURO, sem rede. Depois da leitura da IA, monta as
// entradas de sentidoConferidoPura (buraco 1), lugarConhecidoPura (buraco 4) e reservaIrmaPura (buraco 5) e devolve
// o que REPROVARIA. Nunca altera o pedido, nunca fala com cliente; qualquer falha vira lista vazia.

import { normalizarTexto } from "./grafia.ts";
import { ladoEscrito, paradaDoInterior } from "./ladoDaRota.ts";
import { conferirLugar, type Equivalencia } from "./lugarConhecidoPura.ts";
import { conferirSentido, type LadoDoLugar, type LadosDoItem } from "./sentidoConferidoPura.ts";
import { reservaIrma, type ReservaDoDia } from "./reservaIrmaPura.ts";

/** O que o leitor devolveu, só os campos que as conferências leem. */
export type PedidoLidoEmSombra = {
  tipo?: string | null;
  data?: string | null;
  direcao?: string | null;
  ponto?: string | null;
  bairro?: string | null;
  endereco?: string | null;
  desembarque?: string | null;
  cidade_dita?: string | null;
  passageiro_nome?: string | null;
  passageiro_telefone?: string | null;
  nome_informado?: string | null;
};

export type ContextoDosLados = {
  bairros: { neighborhood: string }[];
  locaisDeOutros: string[];
  /** o texto aparece em ruas/referências de Pirapemas ou Cantanhede na base (fn_lugares_no_texto)? */
  lugarNaBase: (texto: string) => boolean;
};

export type Reprovacao = { conferencia: "sentido" | "lugar" | "reserva_irma"; motivo: string; sugestao: string | null };

const PONTOS_DE_SAO_LUIS = new Set(["retorno", "rodoviaria", "postocarone", "br"]);
const PONTOS_DO_INTERIOR = new Set(["pirapemas", "cantanhede"]);

function ladoDoTexto(texto: string, ctx: ContextoDosLados): LadoDoLugar {
  if (!texto.trim()) return "desconhecido";
  const l = ladoEscrito(texto, { bairros: ctx.bairros, locaisDeOutros: ctx.locaisDeOutros });
  // bairro de São Luís que também é rua/lugar do interior (Vila Palmeira, Santa Bárbara) não prova o lado
  if (l === "sao_luis" && ctx.lugarNaBase(texto) && !ladoEscrito(texto, { locaisDeOutros: ctx.locaisDeOutros })) return "ambiguo";
  if (l) return l;
  return ctx.lugarNaBase(texto) ? "ambiguo" : "desconhecido";
}

/** Entrada do sentido: de que lado fica cada ponta, pelo banco (bairros, locais da BR, pontos, lugares das cidades). */
export function montarLados(p: PedidoLidoEmSombra, ctx: ContextoDosLados): LadosDoItem {
  const ponto = normalizarTexto(p.ponto ?? "").replace(/\s/g, "");
  const textoEmbarque = [p.endereco, p.bairro].filter(Boolean).join(" ");
  let embarque: LadoDoLugar = ladoDoTexto(textoEmbarque, ctx);
  // Posto Carone e o trecho da BR são embarque de São Luís
  const naBr = / (br|carone) /.test(` ${normalizarTexto(textoEmbarque)} `) && !paradaDoInterior(textoEmbarque);
  // bairro da tabela escrito sozinho ("Turu") é São Luís, mesmo curto
  const soOBairro = embarque === "desconhecido" && ctx.bairros.some((b) => normalizarTexto(b.neighborhood) === normalizarTexto(textoEmbarque));
  // Buscar em Casa só existe em São Luís, a não ser que o endereço escrito diga a cidade do interior
  if (naBr || soOBairro || PONTOS_DE_SAO_LUIS.has(ponto) || (ponto === "busca" && !paradaDoInterior(textoEmbarque))) embarque = "sao_luis";
  else if (PONTOS_DO_INTERIOR.has(ponto)) embarque = "interior";
  const cidadeDita = !!(p.cidade_dita && String(p.cidade_dita).trim()) || !!paradaDoInterior(textoEmbarque);
  const embarqueParada = paradaDoInterior(textoEmbarque) ?? (PONTOS_DO_INTERIOR.has(ponto) ? (ponto as "pirapemas" | "cantanhede") : null);
  const desembarqueTexto = p.desembarque ?? "";
  return {
    embarque,
    desembarque: ladoDoTexto(desembarqueTexto, { ...ctx, lugarNaBase: () => false }),
    embarqueParada,
    desembarqueParada: paradaDoInterior(desembarqueTexto),
    cidadeDita,
  };
}

/** Retrato enxuto de uma linha de `reservations` (com cliente e viagem) para `reservaIrma`. */
export type LinhaDoDia = {
  status?: string | null;
  customers?: { name?: string | null; phone?: string | null; phone_secondary?: string | null } | null;
  trips?: { trip_date?: string | null; direction?: string | null } | null;
};
export function montarRetrato(linhas: LinhaDoDia[]): ReservaDoDia[] {
  const r: ReservaDoDia[] = [];
  for (const l of linhas) {
    const dir = l.trips?.direction;
    if (!l.trips?.trip_date || !l.customers?.phone || (dir !== "ida" && dir !== "volta")) continue;
    r.push({
      telefone: l.customers.phone,
      nome: l.customers.name ?? null,
      data: l.trips.trip_date,
      direcao: dir,
      status: l.status ?? null,
      telefones_ligados: l.customers.phone_secondary ? [l.customers.phone_secondary] : [],
    });
  }
  return r;
}

export type EntradaDaSombra = {
  pedidos: PedidoLidoEmSombra[];
  telefone: string;
  nomeDoCliente?: string | null;
  ctx: ContextoDosLados;
  equivalencias: Equivalencia[];
  /** retrato das reservas vivas do dia, por data (AAAA-MM-DD) */
  retratoDoDia: (data: string) => ReservaDoDia[];
};

/** Roda as três conferências em cada pedido. Nunca lança e nunca muda `pedidos`. */
export function conferenciasEmSombra(e: EntradaDaSombra): Reprovacao[] {
  const out: Reprovacao[] = [];
  for (const p of e.pedidos ?? []) {
    try {
      if ((p.tipo ?? "passagem") === "encomenda") continue;
      const dir = p.direcao === "ida" || p.direcao === "volta" ? p.direcao : null;
      if (dir) {
        const s = conferirSentido({ sentido: dir }, montarLados(p, e.ctx));
        if (s.veredito === "errado") out.push({ conferencia: "sentido", motivo: s.motivo, sugestao: s.sentidoCerto });
        else if (s.veredito === "perguntar") out.push({ conferencia: "sentido", motivo: s.motivo, sugestao: "perguntar" });
      }
    } catch { /* conferência nunca quebra a leitura */ }
    try {
      if (p.direcao === "ida") {
        const ponto = normalizarTexto(p.ponto ?? "");
        const l = conferirLugar(
          { textoDoEmbarque: [p.endereco, p.bairro].filter(Boolean).join(" "), ponto: ponto && ponto !== "busca" ? p.ponto ?? null : null, buscaEmCasa: !ponto || ponto === "busca" },
          e.equivalencias,
        );
        if (!l.ok) out.push({ conferencia: "lugar", motivo: `${l.motivo}: ${l.lugar}`, sugestao: l.pontoSugerido });
      }
    } catch { /* idem */ }
    try {
      const dir = p.direcao === "ida" || p.direcao === "volta" ? p.direcao : null;
      const telefone = p.passageiro_telefone || e.telefone;
      if (dir && p.data && telefone) {
        const r = reservaIrma(
          { telefone, nome: p.passageiro_nome ?? p.nome_informado ?? e.nomeDoCliente ?? null, data: p.data, direcao: dir },
          e.retratoDoDia(p.data),
        );
        if (r.decisao !== "nova") out.push({ conferencia: "reserva_irma", motivo: r.decisao, sugestao: r.decisao });
      }
    } catch { /* idem */ }
  }
  return out;
}
