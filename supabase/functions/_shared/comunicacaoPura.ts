// Confere o texto final ao cliente contra o que foi realmente gravado (requisito 3.7). PURO: só observação (#841).
// Não barra nem muda texto; quem barra afirmação sem gravação é problemasDaResposta (agentePuro).

export type Gravado = {
  acao: "criar" | "alterar" | "cancelar";
  trip_date?: string | null;
  direction?: string | null;
  valor?: number | null; // opcional: o Feito de hoje não traz valor; confere só se vier
};

const RE_CRIOU = /\b(?:confirmei|garanti|registrei|reservei|fiz)\b|\b(?:reserva|passagem|passagens|vaga)s?\b[^.!?\n]{0,60}\b(?:confirmad|garantid|feit|registrad)[oa]s?\b/i;
const RE_ALTEROU = /\b(?:remarquei|alterei|atualizei|mudei|troquei)\b|\b(?:reserva|passagem|passagens)s?\b[^.!?\n]{0,60}\b(?:remarcad|alterad|atualizad)[oa]s?\b/i;
const RE_CANCELOU = /\b(?:cancelei|desmarquei)\b|\b(?:reserva|passagem|passagens)s?\b[^.!?\n]{0,60}\b(?:cancelad|desmarcad)[oa]s?\b/i;

const sem = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "");
const dinheiro = (n: number) => n.toFixed(2).replace(".", ",");

/** Devolve códigos curtos de divergência (sem dado pessoal). `ok` = nenhuma. */
export function confereComResultado(texto: string, gravados: Gravado[]): { ok: boolean; divergencias: string[] } {
  const div: string[] = [];
  const t = sem(texto);
  const fez = (a: Gravado["acao"]) => gravados.some((g) => g.acao === a);
  if (RE_CRIOU.test(t) && !fez("criar")) div.push("afirma_criada_sem_gravacao");
  if (RE_ALTEROU.test(t) && !fez("alterar")) div.push("afirma_alterada_sem_gravacao");
  if (RE_CANCELOU.test(t) && !fez("cancelar")) div.push("afirma_cancelada_sem_gravacao");

  const datas = gravados.map((g) => g.trip_date).filter((d): d is string => !!d);
  if (datas.length) {
    const dosTextos = [...t.matchAll(/\b(\d{1,2})\/(\d{1,2})\b/g)].map((m) => `${m[1].padStart(2, "0")}/${m[2].padStart(2, "0")}`);
    const gravadas = datas.map((d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`);
    if (dosTextos.some((d) => !gravadas.includes(d))) div.push("data_diferente_do_gravado");
  }

  const sentidos = new Set(gravados.map((g) => g.direction).filter(Boolean));
  if (sentidos.size) {
    const ida = /\bida\b/i.test(t);
    const volta = /\bvolta\b/i.test(t);
    if (ida !== volta && ((ida && !sentidos.has("ida")) || (volta && !sentidos.has("volta")))) div.push("sentido_diferente_do_gravado");
  }

  const valores = gravados.map((g) => g.valor).filter((v): v is number => typeof v === "number");
  if (valores.length) {
    const dosTextos = [...t.matchAll(/R\$\s*(\d+(?:[.,]\d{1,2})?)/gi)].map((m) => m[1].replace(",", ".")).map((v) => dinheiro(Number(v)));
    if (dosTextos.some((v) => !valores.map(dinheiro).includes(v))) div.push("valor_diferente_do_gravado");
  }
  return { ok: div.length === 0, divergencias: div };
}
