// supabase/functions/_shared/lugarConhecidoPura.ts
//
// Lugar que o banco já conhece (bairro que é parada "Retorno", trecho da BR em Outros, bairro de Cantanhede)
// nunca pode virar "busca em casa" nem ponto errado (issue #631). Módulo PURO: as equivalências chegam
// prontas por parâmetro (fn_lugares_no_texto no interior; São Luís vem de bairro_aliases / locais da migração 110 /
// bot_knowledge categoria 'lugar'). Aqui só se CONFERE; quem troca é a IA ou a pergunta ao cliente.

import { normalizarTexto } from "./grafia.ts";

export type Equivalencia = {
  /** Como o cliente escreve (qualquer grafia; é normalizado aqui). */
  nomes: string[];
  tipo: "ponto" | "outros" | "bairro_cidade";
  /** Ponto de embarque que o banco associa ao lugar (tipo ponto/outros). */
  ponto?: string;
  /** Cidade do lugar (tipo bairro_cidade). */
  cidade?: string;
  /** O que o banco diz: o taxista busca em casa neste lugar? */
  buscaEmCasa: boolean;
  /** Dono, 09/12: o bairro serve ao ponto E à busca em casa (Tirirical, São Cristóvão): dito só ele, pergunta. */
  ambiguo?: boolean;
};

export type LugarConhecido = {
  nome: string;
  tipo: Equivalencia["tipo"];
  ponto: string | null;
  cidade: string | null;
  buscaEmCasa: boolean;
  ambiguo: boolean;
};

const pad = (t: string) => ` ${normalizarTexto(t)} `;

/** Lugares conhecidos citados no texto (palavra inteira; o nome mais longo vence o que está dentro dele). */
export function lugaresConhecidos(texto: string, equivalencias: Equivalencia[]): LugarConhecido[] {
  const t = pad(texto);
  const achados: { nome: string; eq: Equivalencia }[] = [];
  for (const eq of equivalencias) {
    for (const nome of eq.nomes) {
      const nn = normalizarTexto(nome);
      if (nn && t.includes(` ${nn} `)) achados.push({ nome: nn, eq });
    }
  }
  return achados
    .filter((a) => !achados.some((b) => b.nome.length > a.nome.length && b.nome.includes(a.nome)))
    .filter((a, i, l) => l.findIndex((b) => b.nome === a.nome) === i)
    .map(({ nome, eq }) => ({
      nome,
      tipo: eq.tipo,
      ponto: eq.ponto ?? null,
      cidade: eq.cidade ?? null,
      buscaEmCasa: eq.buscaEmCasa,
      ambiguo: eq.ambiguo === true,
    }));
}

export type ItemDeLugar = { textoDoEmbarque: string; ponto: string | null; buscaEmCasa: boolean };
export type ConferenciaDeLugar =
  | { ok: true }
  | { ok: false; motivo: "busca_em_casa_de_lugar_conhecido" | "ponto_diferente_do_banco" | "perguntar_ponto_ou_busca"; lugar: string; pontoSugerido: string | null };

/** Reprova item que trata lugar conhecido como endereço solto ou com outro ponto; não corrige. */
export function conferirLugar(item: ItemDeLugar, equivalencias: Equivalencia[]): ConferenciaDeLugar {
  for (const l of lugaresConhecidos(item.textoDoEmbarque, equivalencias)) {
    if (l.tipo === "bairro_cidade") continue; // só informa cidade; não impõe ponto
    // bairro que é ponto e também é atendido em casa: só o cliente sabe qual (nunca decide)
    if (l.ambiguo) return { ok: false, motivo: "perguntar_ponto_ou_busca", lugar: l.nome, pontoSugerido: l.ponto };
    if (l.ponto && item.buscaEmCasa && !l.buscaEmCasa) {
      return { ok: false, motivo: "busca_em_casa_de_lugar_conhecido", lugar: l.nome, pontoSugerido: l.ponto };
    }
    if (l.ponto && item.ponto && normalizarTexto(item.ponto) !== normalizarTexto(l.ponto)) {
      return { ok: false, motivo: "ponto_diferente_do_banco", lugar: l.nome, pontoSugerido: l.ponto };
    }
  }
  return { ok: true };
}
