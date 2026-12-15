// supabase/functions/_shared/provaPorCampoPura.ts
//
// Prova por campo (issue #630, buraco 3 do plano do atendente): a IA separa o que o cliente PEDE do que
// ele CONTA e cita a frase de cada campo; o código só CONFERE a citação. Sem lista de frases de intenção.
// Pura: sem rede e sem Deno.env.

import { normalizarTexto } from "./grafia.ts";
import { extrairNumeros } from "./botGuard.ts";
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

// ---------------------------------------------------------------------------------------------------------
// Proveniência por campo na SAÍDA (Fase 3, passo 5). Só calcula; o chamador loga em modo sombra.
// O botGuard aceita um número se ele aparece em QUALQUER fonte; aqui o número com unidade ao lado
// ("R$", "h", "vaga", "passagem") só vale se vier de fonte da MESMA categoria.
// ---------------------------------------------------------------------------------------------------------

export type CategoriaDeNumero = "preco" | "horario" | "vaga" | "quantidade";
/** "empresa"/"historico" valem para tudo; "cliente" só para quantidade; o resto é a categoria da ferramenta. */
export type CategoriaDaFonte = CategoriaDeNumero | "reserva" | "pagamento" | "empresa" | "historico" | "cliente";
export type FonteComCategoria = { categoria: CategoriaDaFonte | CategoriaDaFonte[]; texto: string };
export type MotivoDaSaida = { tipo: "numero_de_outra_categoria" | "confirmada_com_pendente"; categoria?: CategoriaDeNumero };

/** Categorias que o resultado de uma ferramenta pode fundamentar (nomes reais em agenteFerramentas.ts). */
export function categoriaDaFerramenta(nome: string): CategoriaDaFonte[] {
  if (nome === "calcular_valor" || nome === "listar_pontos_e_precos") return ["preco"];
  if (nome === "consultar_viagem" || nome === "andamento_da_viagem") return ["horario", "vaga"];
  if (/reserva/.test(nome)) return ["reserva"];
  if (/pagamento/.test(nome)) return ["pagamento"];
  return [];
}

const PODE_FUNDAMENTAR: Record<CategoriaDeNumero, CategoriaDaFonte[]> = {
  preco: ["preco", "reserva", "empresa", "historico"],
  horario: ["horario", "reserva", "empresa", "historico"],
  vaga: ["vaga", "empresa", "historico"],
  quantidade: ["reserva", "cliente", "empresa", "historico"],
};

// Só número com unidade colada é classificado; CEP, rua, ano, telefone e data ficam sem categoria.
const RE_ITEM = /(R\$\s*)?(?<![\d:.,/-])(\d{1,2}\s*[h:]\s*\d{2}|\d{1,2}h\b|\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:,\d{1,2})?)(?![\d:/-]|\.\d)(\s*(?:reais|real|vagas?|lugares?|lugar|passagens?|passageiros?|pessoas?))?/gi;

function categoriaDoNumero(m: RegExpMatchArray): CategoriaDeNumero | null {
  const [, rs, num, unidade] = m;
  if (/[h:]/i.test(num)) return "horario";
  if (rs || /^real/i.test((unidade ?? "").trim())) return "preco";
  const u = (unidade ?? "").trim().toLowerCase();
  if (/^(vaga|lugar)/.test(u)) return "vaga";
  if (/^(passagem|passageiro|pessoa)/.test(u)) return "quantidade";
  return null;
}

const canon = (s: string) => extrairNumeros(s)[0];

/** Motivos pelos quais a saída seria reprovada (lista vazia = ok). `situacao.pendente`: o resultado foi "esperando o sim". */
export function conferirSaida(
  texto: string,
  fontes: FonteComCategoria[],
  situacao: { pendente?: boolean } = {},
): MotivoDaSaida[] {
  const motivos: MotivoDaSaida[] = [];
  const dosCampos = new Map<CategoriaDaFonte, Set<string>>();
  for (const f of fontes) {
    for (const c of [f.categoria].flat()) {
      const set = dosCampos.get(c) ?? new Set<string>();
      for (const n of extrairNumeros(f.texto)) set.add(n);
      dosCampos.set(c, set);
    }
  }
  const vistos = new Set<string>();
  for (const m of texto.matchAll(RE_ITEM)) {
    const cat = categoriaDoNumero(m);
    if (!cat) continue;
    const n = canon(m[2]);
    if (!n || vistos.has(`${cat}:${n}`)) continue;
    vistos.add(`${cat}:${n}`);
    // número fundamentado só em OUTRA categoria (ou só no que o cliente escreveu, se não for quantidade)
    if (!PODE_FUNDAMENTAR[cat].some((c) => dosCampos.get(c)?.has(n))) {
      motivos.push({ tipo: "numero_de_outra_categoria", categoria: cat });
    }
  }
  if (situacao.pendente && /\b(?:confirmad[ao]s?|confirmei)\b/i.test(texto) && !/\b(?:n[ãa]o|ainda)\b[^.!?\n]{0,30}\bconfirmad/i.test(texto)) {
    motivos.push({ tipo: "confirmada_com_pendente" });
  }
  return motivos;
}
