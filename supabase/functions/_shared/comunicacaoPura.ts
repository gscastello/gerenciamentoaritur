// Confere o texto final ao cliente contra o que foi realmente gravado (requisito 3.7). PURO.
// divergenciasDeCampo (data, sentido, quantidade, valor) BARRA a resposta no agente; confirmacaoDoGravado monta o
// texto padrão do que foi gravado quando a retentativa ainda diverge. Afirmação sem gravação: problemasDaResposta.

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
const frase = (t: string, i: number) => {
  const ini = Math.max(t.lastIndexOf(".", i), t.lastIndexOf("!", i), t.lastIndexOf("?", i), t.lastIndexOf("\n", i)) + 1;
  const fim = t.slice(i).search(/[!?\n]|\.(?!\d)/);
  return t.slice(ini, fim < 0 ? t.length : i + fim);
};
const NEGA = /\b(?:nao|nem|nunca|jamais|nenhum\w*)\b/i;
const ANCORA = /\b(?:reservad|confirmad|garantid|registrad|remarcad|alterad|atualizad|cancelad|pronto|feit[oa]s?|reservei|confirmei)\w*/i;
/** Frases do texto (já sem acento); `q` = termina em "?" (pergunta/proposta, não afirma gravação). */
// pergunta que pede aval ao trecho proposto (diferente de "qual o nome?")
const PROPOE = /\b(?:posso|podemos|pode|certo|ne|correto|confirm\w*|quer|ok|isso|fecha)\b/i;
// frase que abre outro trecho ("E a volta, domingo 22/11: ...") e é seguida de "posso confirmar?"
const TRECHO_NOVO = /^\W*(?:e|pra|para|ja|ainda)?\W*(?:a\s+)?(?:volta|ida)\b/i;
const frases = (t: string) => [...t.matchAll(/[^.!?\n]*?(?:\.(?!\d)|[!?\n]|$)/g)].filter((m) => m[0].trim()).map((m) => ({ txt: m[0], q: m[0].trimEnd().endsWith("?") }));
const dinheiro = (n: number) => n.toFixed(2).replace(".", ",");

/** Devolve códigos curtos de divergência (sem dado pessoal). `ok` = nenhuma. */
export function confereComResultado(texto: string, gravados: Gravado[], contexto: Gravado[] = []): { ok: boolean; divergencias: string[] } {
  const div: string[] = [];
  const t = sem(texto);
  const fez = (a: Gravado["acao"]) => gravados.some((g) => g.acao === a);
  // afirmação negada ("ainda não reservei") não é afirmação
  const afirma = (re: RegExp) => [...t.matchAll(new RegExp(re.source, "gi"))].some((m) => !NEGA.test(frase(t, m.index ?? 0)));
  if (afirma(RE_CRIOU) && !fez("criar")) div.push("afirma_criada_sem_gravacao");
  if (afirma(RE_ALTEROU) && !fez("alterar")) div.push("afirma_alterada_sem_gravacao");
  if (afirma(RE_CANCELOU) && !fez("cancelar")) div.push("afirma_cancelada_sem_gravacao");

  // data/sentido só valem na frase que AFIRMA o gravado: pergunta ("...?") ou a frase logo antes de uma pergunta sem verbo de gravação é proposta de outro trecho
  const fs = frases(t);
  // "Reservado! Volta de 27/12 ...": o verbo solto (sem data) na frase anterior ancora a frase seguinte como gravada, não como proposta
  const ancoraSolta = (i: number) => !!fs[i - 1] && !fs[i - 1].q && ANCORA.test(fs[i - 1].txt) && !/\d\/\d/.test(fs[i - 1].txt);
  const afirmadas = fs.filter((f, i) => !f.q && !(!ANCORA.test(f.txt) && !ancoraSolta(i) && TRECHO_NOVO.test(f.txt) && fs[i + 1]?.q && PROPOE.test(fs[i + 1].txt))).map((f) => f.txt);
  const ta = afirmadas.join(" ").replace(/\bpor volta (?:de|da|das|do|dos)\b/gi, "por_volta");

  const datas = gravados.map((g) => g.trip_date).filter((d): d is string => !!d);
  if (datas.length) {
    // data citada como alternativa ("a próxima é 27/12", "outra data") não é a gravada; "e outra na BR" (a outra passagem) não é alternativa
    const dosTextos = [...ta.matchAll(/\b(\d{1,2})\/(\d{1,2})\b/g)].filter((m) => !/proxim|\boutr[ao]s?\s+(?:data|dia|viagem|opcao|horario|saida|semana)|alternativ|tambem|em vez/i.test(frase(ta, m.index ?? 0))).map((m) => `${m[1].padStart(2, "0")}/${m[2].padStart(2, "0")}`);
    // data de outro trecho já gravado antes (contexto) também é do cliente, não invenção
    const gravadas = [...datas, ...contexto.map((g) => g.trip_date).filter((d): d is string => !!d)].map((d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`);
    if (dosTextos.some((d) => !gravadas.includes(d))) div.push("data_diferente_do_gravado");
  }

  const sentidos = new Set([...gravados, ...contexto].map((g) => g.direction).filter(Boolean));
  if (sentidos.size) {
    const ida = /\bida\b/i.test(ta);
    const volta = /\bvolta\b/i.test(ta);
    if (ida !== volta && ((ida && !sentidos.has("ida")) || (volta && !sentidos.has("volta")))) div.push("sentido_diferente_do_gravado");
  }

  const quantidades = gravados.map((g) => g.quantidade).filter((q): q is number => typeof q === "number");
  if (quantidades.length) {
    // "restam 5 vagas" fala da viagem, não da reserva
    const dosTextos = [...t.matchAll(/\b(\d+|um|uma|dois|duas|tres|quatro|cinco|seis)\s+(?:passagem|passagens|vagas?|lugares?)\b/gi)].filter((m) => !/\b(?:restam?|sobram?|sobra|temos|tem|ha|disponiv\w*|livres?)\b/i.test(frase(t, m.index ?? 0))).map((m) => NUM_EXTENSO[m[1].toLowerCase()] ?? Number(m[1]));
    // "as 3 passagens" com 3 reservas de 1 no turno: vale a soma
    const soma = quantidades.reduce((a, b) => a + b, 0);
    if (dosTextos.some((q) => !quantidades.includes(q) && q !== soma)) div.push("quantidade_diferente_do_gravado");
  }

  const campos = gravados.flatMap((g) => [g.valor, g.valor_unitario, g.valor_total]);
  if (campos.some((v) => v !== undefined)) {
    const valores = campos.filter((v): v is number => typeof v === "number").map(dinheiro);
    const dosTextos = [...t.matchAll(/R\$\s*(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)/gi)].map((m) => dinheiro(Number(m[1].includes(",") ? m[1].replace(/\./g, "").replace(",", ".") : /\.\d{3}\b/.test(m[1]) ? m[1].replace(/\./g, "") : m[1])));
    if (dosTextos.some((v) => !valores.includes(v))) div.push("valor_diferente_do_gravado");
  }
  return { ok: div.length === 0, divergencias: div };
}

/** Só os códigos de campo (data, sentido, quantidade, valor): os que barram a resposta. */
/** Trechos do pedido de turnos anteriores da mesma conversa (já lidos do banco): só data/sentido, para a conferência não barrar o que o cliente já combinou. */
export const contextoDoPedido = (itens: { acao: Gravado["acao"]; campos: { trip_date?: string | null; direction?: string | null } }[]): Gravado[] =>
  itens.map((i) => ({ acao: i.acao, trip_date: i.campos.trip_date ?? null, direction: i.campos.direction ?? null }));

export const divergenciasDeCampo = (texto: string, gravados: Gravado[], contexto: Gravado[] = []): string[] =>
  confereComResultado(texto, gravados, contexto).divergencias.filter((d) => !d.startsWith("afirma_"));

const PEDIDO_DO_BARRAMENTO: Record<string, string> = {
  data_diferente_do_gravado: "uma data que não é a gravada",
  sentido_diferente_do_gravado: "um sentido (ida/volta) diferente do gravado",
  quantidade_diferente_do_gravado: "uma quantidade diferente da gravada",
  valor_diferente_do_gravado: "um valor diferente do gravado",
};
/** Texto para o modelo refazer, sem repetir dado do cliente. */
export const motivoDoBarramento = (codigos: string[]): string =>
  `Seu texto traz ${codigos.map((c) => PEDIDO_DO_BARRAMENTO[c] ?? c).join("; ")} em relação ao que as ferramentas gravaram. A mensagem ao cliente deve repetir exatamente a data, o sentido, a quantidade e o valor do resultado das ferramentas (ou não citá-los).`;

/** Confirmação padrão montada só do que foi gravado (sem IA). */
export function confirmacaoDoGravado(gravados: Gravado[]): string {
  const linhas = gravados.map((g) => {
    const dia = g.trip_date ? ` para ${g.trip_date.slice(8, 10)}/${g.trip_date.slice(5, 7)}` : "";
    const sentido = g.direction ? `, na ${g.direction}` : "";
    const qtd = typeof g.quantidade === "number" ? `, ${g.quantidade} ${g.quantidade === 1 ? "passagem" : "passagens"}` : "";
    const total = g.valor_total ?? g.valor;
    const valor = typeof total === "number" ? `, R$ ${dinheiro(total)}` : g.valor_total === null || g.valor_unitario === null ? ", valor a confirmar" : "";
    const verbo = g.acao === "cancelar" ? "Passagem cancelada" : g.acao === "alterar" ? "Passagem remarcada" : "Reserva confirmada";
    return `${verbo}${dia}${sentido}${qtd}${valor}.`;
  });
  return linhas.join("\n");
}
