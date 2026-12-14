// supabase/functions/_shared/provaPorCampoPura.ts
//
// Prova por campo (issue #630, buraco 3 do plano do atendente): a IA separa o que o cliente PEDE do que
// ele CONTA e cita a frase de cada campo; o código só CONFERE a citação. Sem lista de frases de intenção.
// Pura: sem rede e sem Deno.env.

import { normalizarTexto } from "./grafia.ts";
import { datasEscritas } from "./pedidoDoCliente.ts";

export type FalaDaConversa = { id: number | string; quem: "cliente" | "equipe" | "bot"; texto: string; em: string };

/** Trecho que a IA leu e decidiu NÃO usar. */
export type TrechoDeContexto = {
  tipo: "compromisso" | "parente" | "motivo" | "endereco_de_outro" | "outro_pedido" | "historia";
  trecho: string;
};

export type ProvaDoCampo = {
  valor: string | number | null;
  /** frase literal do cliente */
  prova: string | null;
  /** id da pergunta da empresa que a frase responde */
  responde_a?: number | string | null;
};

/** campo ("dia", "sentido", "quantidade", "embarque", "desembarque", "tipo") -> prova */
export type ItemComProva = { campos: Record<string, ProvaDoCampo | undefined> };

export type MotivoDaProva = { campo: string; motivo: string };

export const CAMPO_DIA = "dia";

const sub = (palha: string, agulha: string): number[] => {
  const pos: number[] = [];
  if (!agulha) return pos;
  for (let i = palha.indexOf(agulha); i >= 0; i = palha.indexOf(agulha, i + 1)) pos.push(i);
  return pos;
};

/**
 * Devolve os motivos de rejeição (lista vazia = item aceito). `obrigatorios`: campos que precisam existir
 * com prova (o chamador decide; ex.: ["dia", "sentido", "quantidade"]). Data que só aparece como contexto
 * não vira reserva: o chamador pergunta ao cliente.
 */
export function conferirProvas(
  item: ItemComProva,
  contexto: TrechoDeContexto[],
  falas: FalaDaConversa[],
  obrigatorios: string[] = [],
): MotivoDaProva[] {
  const erros: MotivoDaProva[] = [];
  const doCliente = falas.filter((f) => f.quem === "cliente").map((f) => ({ f, n: normalizarTexto(f.texto) }));
  const ctx = contexto.map((c) => normalizarTexto(c.trecho)).filter(Boolean);
  const nomes = Object.keys(item.campos).filter((k) => item.campos[k]);

  for (const k of obrigatorios) if (!item.campos[k]) erros.push({ campo: k, motivo: "campo_obrigatorio_ausente" });
  if (!nomes.length) return [...erros, { campo: "*", motivo: "item_sem_prova" }];

  const achadas: Record<string, FalaDaConversa> = {};
  for (const k of nomes) {
    const c = item.campos[k]!;
    const prova = normalizarTexto(c.prova);
    if (!prova) {
      erros.push({ campo: k, motivo: "campo_sem_prova" });
      continue;
    }
    const fala = doCliente.find((x) => x.n.includes(prova));
    if (!fala) {
      erros.push({ campo: k, motivo: "prova_fora_da_fala_do_cliente" });
      continue;
    }
    // cada ocorrência da prova dentro de um trecho que a própria IA marcou como contexto?
    const dentro = (i: number) =>
      ctx.some((t) => sub(fala.n, t).some((j) => i >= j && i + prova.length <= j + t.length));
    if (sub(fala.n, prova).every(dentro)) {
      erros.push({ campo: k, motivo: "prova_em_contexto" });
      continue;
    }
    if (c.responde_a != null) {
      const q = falas.find((x) => String(x.id) === String(c.responde_a));
      if (!q || q.quem === "cliente") {
        erros.push({ campo: k, motivo: "responde_a_nao_e_pergunta_da_empresa" });
        continue;
      }
    }
    achadas[k] = fala.f;
    if (k === CAMPO_DIA) {
      // a data vem do calendário (dia da semana -> data); a prova mais a pergunta que ela responde
      const q = c.responde_a != null ? falas.find((x) => String(x.id) === String(c.responde_a)) : undefined;
      const datas = datasEscritas([
        { texto: String(c.prova), em: fala.f.em },
        ...(q ? [{ texto: q.texto, em: q.em }] : []),
      ]);
      if (!datas.includes(String(c.valor))) erros.push({ campo: k, motivo: "data_diferente_da_prova" });
    }
  }

  const emb = item.campos.embarque, des = item.campos.desembarque;
  if (emb && des && emb.valor != null && normalizarTexto(String(emb.valor)) === normalizarTexto(String(des.valor ?? ""))) {
    erros.push({ campo: "desembarque", motivo: "embarque_igual_ao_desembarque" });
  } else if (emb?.prova && des?.prova && normalizarTexto(emb.prova) === normalizarTexto(des.prova)) {
    // a mesma frase só prova os dois se citar os dois lugares ("de X para Y")
    // ...e um "sim" ao resumo vale se o resumo cita os dois
    const pergunta = emb.responde_a != null ? falas.find((x) => String(x.id) === String(emb.responde_a))?.texto : "";
    const p = normalizarTexto(`${emb.prova} ${pergunta ?? ""}`);
    for (const [k, c] of [["embarque", emb], ["desembarque", des]] as const) {
      if (!p.includes(normalizarTexto(String(c.valor ?? "")))) erros.push({ campo: k, motivo: "mesma_prova_nos_dois_lugares" });
    }
  }
  return erros;
}
