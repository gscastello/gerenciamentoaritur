// supabase/functions/_shared/casoAcaoPura.ts
//
// Formato do `bot_casos.esperado` com ação (issue #628, atendente fase 1). PURO, sem rede.
// Item sem `acao` = `criar` (formato antigo, continua valendo). Espelha a validação de
// rpc_caso_da_correcao (database/148). Não substitui `compararCaso`: ele cuida das viagens a criar.

import { compararCaso, type ResultadoDoCaso, type ViagemDoCaso, type ViagemPlanejada } from "./avaliacaoPura.ts";

export type AlvoDeViagem = { trip_date: string; direction: string; quantity?: number };
export type EsperadoCancelar = AlvoDeViagem & { acao: "cancelar" };
export type EsperadoAlterar = AlvoDeViagem & { acao: "alterar"; muda: Record<string, unknown> };
export type EsperadoPerguntar = { acao: "perguntar"; motivo: string };

export type EsperadoSeparado = {
  criar: ViagemDoCaso[];
  cancelar: EsperadoCancelar[];
  alterar: EsperadoAlterar[];
  perguntar: EsperadoPerguntar | null;
};

/** O que o leitor faria no caso: viagens a criar, o que cancelaria/alteraria, e se perguntaria ao cliente. */
export type AcoesFeitas = {
  planejadas?: ViagemPlanejada[];
  cancelamentos?: AlvoDeViagem[];
  alteracoes?: (AlvoDeViagem & { muda: Record<string, unknown> })[];
  perguntou?: boolean;
};

const DATA = /^\d{4}-\d{2}-\d{2}$/;
const eObjeto = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const qtdOk = (q: unknown) => Number.isInteger(q) && (q as number) >= 1 && (q as number) <= 60;

function dataExiste(s: string): boolean {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** Valida e separa o esperado por ação. Devolve `erro` (texto curto) se algum item estiver fora do formato. */
export function separarEsperado(esperado: unknown): { ok: true; itens: EsperadoSeparado } | { ok: false; erro: string } {
  if (!Array.isArray(esperado)) return { ok: false, erro: "o esperado é uma lista" };
  const itens: EsperadoSeparado = { criar: [], cancelar: [], alterar: [], perguntar: null };
  for (const it of esperado) {
    if (!eObjeto(it)) return { ok: false, erro: "item não é objeto" };
    const acao = (it.acao ?? "criar") as string;
    if (acao === "perguntar") {
      if (typeof it.motivo !== "string" || !it.motivo.trim()) return { ok: false, erro: "perguntar precisa de motivo" };
      itens.perguntar = { acao, motivo: it.motivo.trim() };
      continue;
    }
    if (!["criar", "cancelar", "alterar"].includes(acao)) return { ok: false, erro: `acao desconhecida: ${acao}` };
    if (typeof it.trip_date !== "string" || !DATA.test(it.trip_date) || !dataExiste(it.trip_date)) return { ok: false, erro: "trip_date inválida" };
    if (it.direction !== "ida" && it.direction !== "volta") return { ok: false, erro: "direction inválida" };
    if (acao === "criar") {
      if (!qtdOk(it.quantity)) return { ok: false, erro: "quantity inválida" };
      itens.criar.push(it as unknown as ViagemDoCaso);
    } else if (acao === "cancelar") {
      if (it.quantity !== undefined && it.quantity !== null && !qtdOk(it.quantity)) return { ok: false, erro: "quantity inválida" };
      itens.cancelar.push(it as unknown as EsperadoCancelar);
    } else {
      if (!eObjeto(it.muda) || !Object.keys(it.muda).length) return { ok: false, erro: "alterar precisa de muda" };
      itens.alterar.push(it as unknown as EsperadoAlterar);
    }
  }
  if (itens.perguntar && (itens.criar.length || itens.cancelar.length || itens.alterar.length)) {
    return { ok: false, erro: "perguntar não se mistura com outra ação" };
  }
  return { ok: true, itens };
}

const chave = (a: AlvoDeViagem) => `${a.trip_date}|${a.direction}`;
const rot = (a: AlvoDeViagem) => `${a.direction === "volta" ? "Volta" : "Ida"} ${a.trip_date.split("-").reverse().slice(0, 2).join("/")}`;
const mudaIgual = (a: Record<string, unknown>, b: Record<string, unknown>) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

/**
 * Compara o que o leitor faria com o esperado. Pior resultado vence: errado > faltou > pendente > certo.
 * - cancelar/alterar esperado e não feito = faltou; feito sem estar no esperado = errado
 * - perguntar esperado: perguntou e não gravou nada = certo; gravou algo = errado; nada = faltou
 * - esperado criar e o leitor só perguntou = pendente (seguro, não automático)
 */
export function compararCasoComAcoes(esperado: unknown, feito: AcoesFeitas, opcoes: Parameters<typeof compararCaso>[2] = {}): ResultadoDoCaso {
  const sep = separarEsperado(esperado);
  if (!sep.ok) return { resultado: "errado", diferencas: [`caso fora do formato: ${sep.erro}`] };
  const { criar, cancelar, alterar, perguntar } = sep.itens;
  const cancelamentos = feito.cancelamentos ?? [];
  const alteracoes = feito.alteracoes ?? [];
  const planejadas = feito.planejadas ?? [];
  // o que ficou fora do esperado entra no compararCaso como viagem a mais; só ele conhece pendência de criar
  const base = compararCaso(criar, planejadas, opcoes);
  let errado = base.resultado === "errado";
  let faltou = base.resultado === "faltou";
  let pendente = base.resultado === "pendente";
  const diferencas = [...base.diferencas];

  const usadas = new Set<number>();
  for (const e of cancelar) {
    const i = cancelamentos.findIndex((c, k) => !usadas.has(k) && chave(c) === chave(e) && (e.quantity == null || c.quantity == null || c.quantity === e.quantity));
    if (i === -1) {
      faltou = true;
      diferencas.push(`faltou cancelar ${rot(e)}`);
    } else usadas.add(i);
  }
  cancelamentos.forEach((c, k) => {
    if (usadas.has(k)) return;
    errado = true;
    diferencas.push(`cancelaria ${rot(c)} que não devia`);
  });

  const usadasA = new Set<number>();
  for (const e of alterar) {
    const i = alteracoes.findIndex((a, k) => !usadasA.has(k) && chave(a) === chave(e));
    if (i === -1) {
      faltou = true;
      diferencas.push(`faltou alterar ${rot(e)}`);
    } else if (!mudaIgual(e.muda, alteracoes[i].muda)) {
      errado = true;
      diferencas.push(`${rot(e)} alterada errada: ${JSON.stringify(alteracoes[i].muda)} ≠ ${JSON.stringify(e.muda)}`);
      usadasA.add(i);
    } else usadasA.add(i);
  }
  alteracoes.forEach((a, k) => {
    if (usadasA.has(k)) return;
    errado = true;
    diferencas.push(`alteraria ${rot(a)} que não devia`);
  });

  const algoFeito = planejadas.length > 0 || cancelamentos.length > 0 || alteracoes.length > 0;
  if (perguntar) {
    // as ações a mais já viraram "errado" acima (esperado vazio de criar/cancelar/alterar)
    if (!feito.perguntou && !algoFeito) {
      faltou = true;
      diferencas.push(`faltou perguntar ao cliente (${perguntar.motivo})`);
    }
  } else if (feito.perguntou && !errado && !faltou && (criar.length || cancelar.length || alterar.length)) {
    pendente = true;
    diferencas.push("perguntaria ao cliente em vez de agir");
  }
  const resultado = errado ? "errado" : faltou ? "faltou" : pendente && !opcoes.pendenteOk ? "pendente" : "certo";
  return { resultado, diferencas };
}

/**
 * A comparação que o avaliar-bot usa: só o caso que espera um cancelamento passa pelo comparador por ação;
 * os outros seguem exatamente no `compararCaso`, como antes.
 */
export function compararDoCaso(esperado: unknown, feito: AcoesFeitas, opcoes: Parameters<typeof compararCaso>[2] = {}): ResultadoDoCaso {
  return esperaCancelar(esperado)
    ? compararCasoComAcoes(esperado, feito, opcoes)
    : compararCaso((esperado ?? []) as ViagemDoCaso[], feito.planejadas ?? [], opcoes);
}

export function esperaCancelar(esperado: unknown): boolean {
  return Array.isArray(esperado) && esperado.some((e) => eObjeto(e) && e.acao === "cancelar");
}
