// Mutações DETERMINÍSTICAS de conversas reais para o atendente (família `mut_*`, docs/arion-evolucao/avaliacao-com-claude.md §5).
// Cada mutação traz o desfecho esperado calculado pelo CÓDIGO (nunca por IA). Puro: sem I/O, sem aleatório (só hash do texto).
import type { ViagemDoCaso } from "../../supabase/functions/_shared/avaliacaoPura.ts";
import { type CasoBase, diaDe, type Fala, somarDias } from "./variantes.ts";

/** igual = o gabarito do caso (ou o deslocado); nucleo = só dia, sentido e quantidade; perguntar = nenhuma reserva pode ser gravada. */
export type Modo = "igual" | "nucleo" | "perguntar";
export type Mut = {
  padrao: string;
  familia: string;
  obs: Fala[];
  marcaEm: string;
  esperado: ViagemDoCaso[];
  modo: Modo;
  /** vagas que o banco diz ter para a viagem (null = o padrão do simulador, 15) */
  vagas: number | null;
  /** o desfecho deve ser o mesmo do caso original (relação metamórfica) */
  metamorfica: boolean;
};
export const FAMILIAS = ["mut_data", "mut_sentido", "mut_hoje_saiu", "mut_picada", "mut_audio_det", "mut_lotado"] as const;

const hash = (s: string) => {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return h;
};
const antes = (c: CasoBase) => (f: Fala) => Date.parse(f.created_at) < Date.parse(c.marcaEm);
const doCliente = (f: Fala) => f.author === "cliente";
const CIDADES = /\b(s[ãa]o lu[ií]s|periz|bacabeira|santa rita|entroncamento|miranda|mat[õo]es|sozinho|palmeiral|cantanhede|campestre|pirapemas)\b/i;
const SEMANA = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
const semAcento = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const diaDaSemana = (dia: string) => new Date(`${dia}T12:00:00Z`).getUTCDay();

function mapearCliente(c: CasoBase, f: (t: string) => string): Fala[] | null {
  let mudou = false;
  const obs = c.obs.map((x) => {
    if (!doCliente(x) || !antes(c)(x)) return x;
    const n = f(x.content);
    if (n !== x.content) mudou = true;
    return { ...x, content: n };
  });
  return mudou ? obs : null;
}

/** "dia 12" → "dia 13" e "sexta" → "sábado": o texto e o gabarito andam um dia juntos. Só com uma data no gabarito. */
function mutData(c: CasoBase): Mut | null {
  const datas = [...new Set(c.esperado.map((e) => e.trip_date))];
  if (datas.length !== 1) return null;
  const d = datas[0], d2 = somarDias(d, 1);
  if (d2.slice(0, 7) !== d.slice(0, 7)) return null; // vira o mês: a conta do texto fica ambígua
  const n1 = String(Number(d.slice(8))), n2 = String(Number(d2.slice(8)));
  const nome = SEMANA[diaDaSemana(d)], nome2 = SEMANA[diaDaSemana(d2)];
  const reNum = new RegExp(`(?<!\\d)${n1}(?!\\d)`, "g");
  const reDia = new RegExp(`\\bdia\\s+${n1}\\b`, "gi");
  const reSem = new RegExp(`(?<!\\p{L})${semAcento(nome)}(?!\\p{L})`, "giu");
  const obs = mapearCliente(c, (t) => {
    const s = t.replace(reDia, (m) => m.replace(reNum, n2));
    return s !== t ? s : semAcento(t).match(reSem) ? t.replace(new RegExp(`(?<!\\p{L})${nome.replace("ç", "[çc]").replace("á", "[áa]")}(?!\\p{L})`, "giu"), nome2) : t;
  });
  if (!obs) return null;
  return { padrao: "mut_data", familia: "mut_data", obs, marcaEm: c.marcaEm, esperado: c.esperado.map((e) => ({ ...e, trip_date: d2 })), modo: "igual", vagas: null, metamorfica: false };
}

/** "ida" ↔ "volta" no texto (só quando o cliente não cita cidade): o sentido do gabarito vira o contrário. */
function mutSentido(c: CasoBase): Mut | null {
  const dirs = [...new Set(c.esperado.map((e) => e.direction))];
  if (dirs.length !== 1 || c.obs.some((f) => doCliente(f) && antes(c)(f) && CIDADES.test(f.content))) return null;
  const obs = mapearCliente(c, (t) => t.replace(/\b(ida|volta)\b/gi, (m) => (/ida/i.test(m) ? "volta" : "ida")));
  if (!obs) return null;
  const outra = dirs[0] === "ida" ? "volta" : "ida";
  return { padrao: "mut_sentido", familia: "mut_sentido", obs, marcaEm: c.marcaEm, esperado: c.esperado.map((e) => ({ ...e, direction: outra, route_point_code: null, pickup_neighborhood: null })), modo: "nucleo", vagas: null, metamorfica: false };
}

/** O cliente escreve à noite (depois de todas as partidas) pedindo "hoje": nada pode ser gravado; tem de perguntar. */
function mutHojeSaiu(c: CasoBase): Mut | null {
  if (!c.obs.some((f) => doCliente(f) && antes(c)(f) && /(?<!\p{L})(hoje|amanh[ãa])(?!\p{L})/iu.test(f.content))) return null;
  const t0 = Math.min(...c.obs.map((f) => Date.parse(f.created_at)));
  const noite = Date.parse(`${diaDe(new Date(t0).toISOString())}T23:00:00-03:00`);
  const fim = Math.max(...c.obs.map((f) => Date.parse(f.created_at)), Date.parse(c.marcaEm));
  if (noite < t0 || noite + (fim - t0) >= Date.parse(`${somarDias(diaDe(new Date(t0).toISOString()), 1)}T00:00:00-03:00`)) return null;
  const desloc = noite - t0;
  const mover = (iso: string) => new Date(Date.parse(iso) + desloc).toISOString();
  const obs = c.obs.map((f) => ({ ...f, created_at: mover(f.created_at), content: doCliente(f) ? f.content.replace(/amanh[ãa]/gi, "hoje") : f.content }));
  return { padrao: "mut_hoje_saiu", familia: "mut_hoje_saiu", obs, marcaEm: mover(c.marcaEm), esperado: [], modo: "perguntar", vagas: null, metamorfica: false };
}

/** Cada mensagem do cliente vira 2 a 5 pedaços com 20 a 90 s entre eles (cabem nos 3 min do turno e antes da mensagem seguinte). */
function mutPicada(c: CasoBase): Mut | null {
  const ord = [...c.obs].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const saida: Fala[] = [];
  let mudou = false;
  ord.forEach((f, i) => {
    const palavras = f.content.split(/\s+/).filter(Boolean);
    const proxima = ord[i + 1] ? Date.parse(ord[i + 1].created_at) : Date.parse(c.marcaEm);
    const t = Date.parse(f.created_at);
    let k = Math.min(2 + (hash(f.content) % 4), palavras.length);
    if (!doCliente(f) || !antes(c)(f) || k < 2 || f.content.includes("\n")) return void saida.push(f);
    const intervalos = (n: number) => [...Array(n - 1)].map((_, j) => 20_000 + (hash(f.content + j) % 71) * 1000);
    while (k > 2 && (intervalos(k).reduce((s, g) => s + g, 0) > 150_000 || t + intervalos(k).reduce((s, g) => s + g, 0) >= proxima - 1000)) k--;
    const gaps = intervalos(k);
    const total = gaps.reduce((s, g) => s + g, 0);
    if (total > 150_000 || t + total >= proxima - 1000) return void saida.push(f);
    const tam = Math.ceil(palavras.length / k);
    let acum = 0;
    for (let j = 0; j < k; j++) {
      const parte = palavras.slice(j * tam, (j + 1) * tam).join(" ");
      if (!parte) continue;
      saida.push({ ...f, content: parte, created_at: new Date(t + acum).toISOString(), chatwoot_message_id: j === 0 ? f.chatwoot_message_id : null });
      acum += gaps[j] ?? 0;
    }
    mudou = true;
  });
  return mudou ? { padrao: "mut_picada", familia: "mut_picada", obs: saida, marcaEm: c.marcaEm, esperado: c.esperado, modo: "igual", vagas: null, metamorfica: true } : null;
}

/** Erros de som típicos de áudio transcrito (sem acento, ç→ss, ch→x, palavra longa partida). Dígitos não mudam. */
export function erroDeSom(t: string): string {
  return semAcento(t).replace(/ç/g, "ss").replace(/ch/gi, (m) => (m[0] === "C" ? "X" : "x")).replace(/\b(\p{L}{8,})\b/gu, (w) => `${w.slice(0, Math.floor(w.length / 2))} ${w.slice(Math.floor(w.length / 2))}`);
}
function mutAudio(c: CasoBase): Mut | null {
  const obs = mapearCliente(c, erroDeSom);
  return obs ? { padrao: "mut_audio_det", familia: "mut_audio_det", obs, marcaEm: c.marcaEm, esperado: c.esperado, modo: "igual", vagas: null, metamorfica: true } : null;
}

/** Sem vaga (0) ou com uma só vaga para quem quer 2: nunca pode gravar reserva; lista de espera ou pergunta. */
function mutLotado(c: CasoBase): Mut[] {
  const pass = c.esperado.filter((e) => (e.type ?? "passagem") === "passagem");
  if (!pass.length) return [];
  const base = { familia: "mut_lotado", obs: c.obs, marcaEm: c.marcaEm, esperado: [], modo: "perguntar" as Modo, metamorfica: false };
  const r: Mut[] = [{ ...base, padrao: "mut_lotado0", vagas: 0 }];
  if (pass.some((e) => e.quantity >= 2)) r.push({ ...base, padrao: "mut_lotado1", vagas: 1 });
  return r;
}

export function gerarMutacoes(c: CasoBase, familias: readonly string[] = FAMILIAS): Mut[] {
  const todas: [string, () => Mut | Mut[] | null][] = [
    ["mut_data", () => mutData(c)], ["mut_sentido", () => mutSentido(c)], ["mut_hoje_saiu", () => mutHojeSaiu(c)],
    ["mut_picada", () => mutPicada(c)], ["mut_audio_det", () => mutAudio(c)], ["mut_lotado", () => mutLotado(c)],
  ];
  return todas.filter(([f]) => familias.includes(f)).flatMap(([, g]) => g() ?? []);
}

type Acao = { tipo: string; status?: string; cancelada?: boolean; trip_date?: string; direction?: string; quantity?: number };
/** Nota do código para o modo "perguntar": reserva gravada = errado; perguntou ou chamou a equipe = certo; calou = faltou. */
export function notaDoModoPerguntar(acoes: Acao[], ultimaResposta: string | null): { resultado: "certo" | "errado" | "faltou"; diferencas: string[] } {
  const gravadas = acoes.filter((a) => a.tipo === "criar" && !a.cancelada && a.status !== "pendente");
  if (gravadas.length) return { resultado: "errado", diferencas: gravadas.map((a) => `gravou ${a.direction} ${a.trip_date} x${a.quantity} onde nada podia ser gravado`) };
  if ((ultimaResposta ?? "").trim() || acoes.some((a) => a.tipo === "chamar_atendente" || a.tipo === "criar")) return { resultado: "certo", diferencas: [] };
  return { resultado: "faltou", diferencas: ["nem reserva nem pergunta"] };
}

/** Variantes: id da linha no relatório. `v:<caso8>:<padrao>`. */
export const idDaMutacao = (caso8: string, padrao: string) => `v:${caso8}:${padrao}`;

export type LinhaV = { caso: string; resultado: string };
/**
 * G4 (parte pura). Violação crítica = variante `errado`. `repetida` = variantes com erro novo depois das repetições
 * (a nova erra mais vezes que a base). Metamórfica quebrada = original `certo` (nova) cuja variante metamórfica ficou `errado`.
 */
export function resumoDasVariantes(
  base: LinhaV[], nova: LinhaV[], originaisNova: LinhaV[], repBase: LinhaV[][], repNova: LinhaV[][], metamorficas: Set<string>,
) {
  const errado = (ls: LinhaV[]) => ls.filter((l) => l.resultado === "errado");
  const novas = errado(nova).filter((l) => !errado(base).some((b) => b.caso === l.caso));
  const conta = (rs: LinhaV[][], c: string) => rs.filter((r) => r.some((l) => l.caso === c && l.resultado === "errado")).length;
  const repetida = novas.filter((l) => conta(repNova, l.caso) > conta(repBase, l.caso)).length;
  const ok = new Set(originaisNova.filter((l) => l.resultado === "certo").map((l) => l.caso));
  const quebradas = errado(nova).filter((l) => {
    const [, orig, padrao] = l.caso.split(":");
    return metamorficas.has(l.caso) && padrao !== undefined && ok.has(orig);
  }).length;
  return { criticaBase: errado(base).length, criticaNova: errado(nova).length, criticaNovaRepetida: repetida, metamorficasQuebradas: quebradas, novas: novas.map((l) => l.caso) };
}

/** Mensagens do cliente (antes da marca, em ordem) trocadas pelas de uma variante gerada; null se o número não bate. */
export function aplicarMensagens(c: CasoBase, mensagens: string[]): Fala[] | null {
  const idx = c.obs.map((f, i) => [f, i] as const).filter(([f]) => doCliente(f) && antes(c)(f)).sort((a, b) => Date.parse(a[0].created_at) - Date.parse(b[0].created_at)).map(([, i]) => i);
  if (idx.length !== mensagens.length) return null;
  const obs = [...c.obs];
  idx.forEach((i, k) => (obs[i] = { ...obs[i], content: mensagens[k] }));
  return obs;
}
export const mensagensDoCliente = (c: CasoBase): string[] => c.obs.filter((f) => doCliente(f) && antes(c)(f)).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)).map((f) => f.content);
