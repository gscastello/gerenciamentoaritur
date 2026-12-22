// Confere o texto final ao cliente contra o que foi realmente gravado (requisito 3.7). PURO: só observação (#841).
// Não barra nem muda texto; quem barra afirmação sem gravação é problemasDaResposta (agentePuro).

export type Gravado = {
  acao: "criar" | "alterar" | "cancelar";
  trip_date?: string | null;
  direction?: string | null;
  quantidade?: number; // confere só se vier
  valor?: number | null;
  valor_unitario?: number | null; // null = preço a confirmar; undefined = não sei (não confere)
  valor_total?: number | null;
};

const RE_CRIOU = /\b(?:confirmei|garanti|registrei|reservei|fiz)\b|\b(?:reserva|passagem|passagens|vaga)s?\b[^.!?\n]{0,60}\b(?:confirmad|garantid|feit|registrad)[oa]s?\b/i;
const RE_ALTEROU = /\b(?:remarquei|alterei|atualizei|mudei|troquei)\b|\b(?:reserva|passagem|passagens)s?\b[^.!?\n]{0,60}\b(?:remarcad|alterad|atualizad)[oa]s?\b/i;
const RE_CANCELOU = /\b(?:cancelei|desmarquei)\b|\b(?:reserva|passagem|passagens)s?\b[^.!?\n]{0,60}\b(?:cancelad|desmarcad)[oa]s?\b/i;

const sem = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "");
const NUM_EXTENSO: Record<string, number> = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6 };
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

  const quantidades = gravados.map((g) => g.quantidade).filter((q): q is number => typeof q === "number");
  if (quantidades.length) {
    const dosTextos = [...t.matchAll(/\b(\d+|um|uma|dois|duas|tres|quatro|cinco|seis)\s+(?:passagem|passagens|vagas?|lugares?)\b/gi)].map((m) => NUM_EXTENSO[m[1].toLowerCase()] ?? Number(m[1]));
    if (dosTextos.some((q) => !quantidades.includes(q))) div.push("quantidade_diferente_do_gravado");
  }

  const campos = gravados.flatMap((g) => [g.valor, g.valor_unitario, g.valor_total]);
  if (campos.some((v) => v !== undefined)) {
    const valores = campos.filter((v): v is number => typeof v === "number").map(dinheiro);
    const dosTextos = [...t.matchAll(/R\$\s*(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)/gi)].map((m) => dinheiro(Number(m[1].includes(",") ? m[1].replace(/\./g, "").replace(",", ".") : /\.\d{3}\b/.test(m[1]) ? m[1].replace(/\./g, "") : m[1])));
    if (dosTextos.some((v) => !valores.includes(v))) div.push("valor_diferente_do_gravado");
  }
  return { ok: div.length === 0, divergencias: div };
}
