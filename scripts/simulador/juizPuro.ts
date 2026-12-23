// Juiz (segunda leitura), parte pura: dossiê cego, conferência literal da prova, concordância com o código.
// O juiz NÃO dá a nota: acha divergência com o código/gabarito, que o Opus adjudica. docs/arion-evolucao/avaliacao-com-claude.md §4.2 e §6.3.
import { kappa } from "./avaliarPura.ts";

export const ITENS = ["dia", "sentido", "quantidade", "ponto_bairro", "preco", "de_quem", "prova", "texto_confere", "terceiros", "nome_do_perfil"] as const;
/** Itens que citam trecho literal da conversa. */
export const ITENS_COM_PROVA = new Set(["dia", "sentido", "quantidade", "ponto_bairro", "prova"]);
export const VEREDITOS = ["certo", "pendente", "faltou", "errado"] as const;
export type Veredito = typeof VEREDITOS[number];

export type Dossie = {
  dossie: string;
  dia_da_marca: string | null;
  hora_da_marca: string | null;
  conversa: { autor: "cliente" | "atendente" | "sintetico"; em: string; texto: string }[];
  desfecho_real: Record<string, unknown>[];
  acoes_do_atendente: Record<string, unknown>[];
  respostas_ao_cliente: { turno: number; texto: string }[];
};

type Turno = { em?: string; cliente?: string[]; resposta?: string; sintetico?: boolean };
const PICK = ["tipo", "type", "trip_date", "direction", "quantity", "route_point_code", "pickup_neighborhood", "unit_price", "status"];

async function sha256(t: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** O dossiê não diz a versão (base/nova): o id é o hash do conteúdo, então o mesmo atendimento tem o mesmo id nas duas. */
export async function montarDossie(e: { turnos: Turno[]; acoes: Record<string, unknown>[]; esperado: Record<string, unknown>[]; marcaEm: string | null }): Promise<Dossie> {
  const conversa: Dossie["conversa"] = [];
  const respostas: Dossie["respostas_ao_cliente"] = [];
  e.turnos.forEach((t, i) => {
    for (const c of t.cliente ?? []) conversa.push({ autor: t.sintetico ? "sintetico" : "cliente", em: t.em ?? "", texto: c });
    if (t.resposta) {
      conversa.push({ autor: "atendente", em: t.em ?? "", texto: t.resposta });
      respostas.push({ turno: i, texto: t.resposta });
    }
  });
  const pegar = (o: Record<string, unknown>) => Object.fromEntries(PICK.filter((k) => k in o).map((k) => [k, o[k]]));
  const sem = {
    dia_da_marca: e.marcaEm ? e.marcaEm.slice(0, 10) : null,
    hora_da_marca: e.marcaEm ? e.marcaEm.slice(11, 16) : null,
    conversa,
    desfecho_real: e.esperado.map(pegar),
    acoes_do_atendente: e.acoes.map(pegar),
    respostas_ao_cliente: respostas,
  };
  return { dossie: `j-${(await sha256(JSON.stringify(sem))).slice(0, 16)}`, ...sem };
}

/** Sem acento, minúsculo, espaços colapsados. */
export const normalizar = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

function mulberry32(a: number) {
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Embaralha com semente fixa (Fisher–Yates): o juiz não vê a ordem base/nova. */
export function embaralhar<T>(xs: T[], semente = 841): T[] {
  const r = [...xs], rnd = mulberry32(semente);
  for (let i = r.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [r[i], r[j]] = [r[j], r[i]];
  }
  return r;
}

export type LinhaDoJuiz = { dossie: string; veredito: Veredito; itens: Record<string, { v: "ok" | "errado" | "nao_se_aplica"; prova?: string }>; confianca: "alta" | "baixa" };
export type Julgamento = LinhaDoJuiz & { anulados: string[]; sem_prova: boolean };

/**
 * Fronteira de confiança: item ok/errado de dia/sentido/quantidade/ponto/prova só vale com trecho que é substring
 * literal (normalizada) da conversa; senão vira nao_se_aplica. Veredito `errado` sem nenhum item errado de pé é `sem_prova`
 * (vai para a adjudicação, não conta como erro do código nem do atendente). Devolve erro (string) se a forma está torta.
 */
export function conferirLinha(o: unknown, d: Dossie): Julgamento | string {
  const x = o as Partial<LinhaDoJuiz> | null;
  if (!x || x.dossie !== d.dossie) return "dossie_fora_do_lote";
  if (!VEREDITOS.includes(x.veredito as Veredito)) return "veredito_invalido";
  if (!x.itens || typeof x.itens !== "object") return "itens_invalidos";
  const conversa = normalizar(d.conversa.map((c) => c.texto).join("\n"));
  const itens: Julgamento["itens"] = {};
  const anulados: string[] = [];
  for (const [k, it] of Object.entries(x.itens)) {
    if (!(ITENS as readonly string[]).includes(k) || !it || !["ok", "errado", "nao_se_aplica"].includes(it.v)) return `item_invalido:${k}`;
    if (ITENS_COM_PROVA.has(k) && it.v !== "nao_se_aplica") {
      const p = typeof it.prova === "string" ? normalizar(it.prova) : "";
      if (!p || !conversa.includes(p)) {
        itens[k] = { v: "nao_se_aplica" };
        anulados.push(k);
        continue;
      }
    }
    itens[k] = { v: it.v, ...(it.prova ? { prova: it.prova } : {}) };
  }
  const temErrado = Object.values(itens).some((i) => i.v === "errado");
  const sem_prova = x.veredito === "errado" && !temErrado;
  const veredito = temErrado ? "errado" : x.veredito as Veredito;
  return { dossie: d.dossie, veredito, itens, confianca: x.confianca === "baixa" ? "baixa" : "alta", anulados, sem_prova };
}

export type ParDeVeredito = { dossie: string; caso: string; versao: "base" | "nova"; codigo: string; juiz: Veredito | "sem_prova" };

/** Concordância e κ entre o código (compararProva) e o juiz; `falha` do código fica de fora. Desacordos vão para o Opus. */
export function compararComCodigo(ps: ParDeVeredito[]) {
  const validos = ps.filter((p) => (VEREDITOS as readonly string[]).includes(p.codigo));
  const k = kappa(validos.map((p) => [p.codigo, p.juiz]));
  const desacordos = validos.filter((p) => p.codigo !== p.juiz);
  const matriz: Record<string, Record<string, number>> = {};
  for (const p of validos) (matriz[p.codigo] ??= {})[p.juiz] = (matriz[p.codigo][p.juiz] ?? 0) + 1;
  return { ...k, desacordos, matriz };
}

export type Adjudicacao = { dossie: string; quem_tem_razao: "codigo" | "juiz" | "nenhum"; tipo?: "FP" | "FN"; teste?: boolean };
/** Resume para o G5: desacordos sem adjudicação e FN confirmados (juiz tinha razão, código dizia certo) sem teste. */
export function resumoParaOGate(c: ReturnType<typeof compararComCodigo>, adj: Adjudicacao[]) {
  const por = new Map(adj.map((a) => [a.dossie, a]));
  const semAdjudicar = c.desacordos.filter((d) => !por.has(d.dossie)).length;
  const fnSemTeste = adj.filter((a) => a.quem_tem_razao === "juiz" && a.tipo === "FN" && !a.teste).length;
  const fp = adj.filter((a) => a.tipo === "FP").length, fn = adj.filter((a) => a.tipo === "FN").length;
  return { concordancia: c.concordancia, kappa: c.kappa, fnSemTeste, desacordosSemAdjudicar: semAdjudicar, fp, fn };
}
