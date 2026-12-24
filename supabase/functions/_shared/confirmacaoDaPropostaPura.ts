// Passo 1.5 (#841): classifica a resposta do sócio a uma proposta pendente pela fala INTEIRA.
// Puro (sem I/O). Usado pela Siri (assistente-voz) via assistenteDecidir.rotaDaFala. Sem regex de prefixo: só confirma a fala
// cujas palavras são TODAS de confirmação; só recusa a fala cujas palavras são TODAS de recusa.

export type Resposta = "confirmar" | "corrigir" | "recusar" | "outra_intencao" | "ambiguo";
export type Decisao = "confirmar" | "recusar" | "interpretar";

const normalizar = (t: string): string =>
  String(t ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/([mnaeiou])\1+/g, "$1") // voz: "simm", "naoo"
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const palavras = (s: string) => new Set(s.split(" "));

const CONFIRMA = palavras(
  "sim s confirma confirmo confirmar confirmado pode gravar lancar fazer faz faca isso mesmo ai ok okay beleza certo correto manda ver grava fechado positivo claro exato perfeito com certeza ta bom tudo uhum aham senhor ser vai la por favor obrigado obrigada",
);
const CONFIRMA_NUCLEO = palavras("sim s confirma confirmo confirmar confirmado pode isso ok okay beleza certo correto manda grava fechado positivo claro exato perfeito uhum aham faz faca");
const RECUSA = palavras(
  "nao n negativo cancela cancelar deixa deixe esquece esqueca para pare errado depois pra la agora de jeito nenhum por favor obrigado obrigada deixa",
);
const RECUSA_NUCLEO = palavras("nao n negativo cancela cancelar deixa deixe esquece esqueca pare errado");

const todasEm = (ts: string[], vocab: Set<string>, nucleo: Set<string>) =>
  ts.length > 0 && ts.length <= 6 && ts.every((p) => vocab.has(p)) && ts.some((p) => nucleo.has(p));

const OUTRA_INTENCAO = /\b(na verdade|alias|antes disso|esquece isso|quero cancelar|queria cancelar|cancela (a|o|essa|esse|tudo)|outra coisa|so uma duvida|me ajuda|quanto custa)\b/;
const HESITACAO = /\b(acho que|talvez|nao sei|sera|depende|ou nao|sei la|quem sabe)\b/;
// Palavras que mexem nos parâmetros da proposta (dia, quantidade, ponto, valor…).
const CORRECAO =
  /\b(mas|porem|contudo|todavia|so que|exceto|menos|mud\w*|troc\w*|alter\w*|coloc\w*|tir\w*|adicion\w*|mais|pessoas?|passagens?|lugares?|vagas?|segunda|terca|quarta|quinta|sexta|sabado|domingo|amanha|hoje|dia|ida|volta|valor|preco|reais|pix|dinheiro|cartao|endereco|rua|bairro|\d+|um|uma|dois|duas|tres|quatro|cinco|seis)\b/;

export function classificarResposta(texto: string): Resposta {
  const t = normalizar(texto);
  if (!t) return "ambiguo";
  const ts = t.split(" ");
  if (HESITACAO.test(t)) return "ambiguo";
  if (todasEm(ts, CONFIRMA, CONFIRMA_NUCLEO)) return "confirmar";
  if (todasEm(ts, RECUSA, RECUSA_NUCLEO)) return "recusar";
  if (OUTRA_INTENCAO.test(t)) return "outra_intencao";
  const comecaSim = CONFIRMA_NUCLEO.has(ts[0]);
  const comecaNao = RECUSA_NUCLEO.has(ts[0]);
  if (CORRECAO.test(t)) return comecaSim || comecaNao ? "corrigir" : "outra_intencao";
  if (comecaSim || comecaNao) return "ambiguo";
  return "outra_intencao";
}

/** Só `confirmar` grava. `recusar` descarta. O resto vai para a IA com a proposta pendente no contexto;
 *  se a IA entender "confirmar" sem a fala exata, o chamador pergunta "Para gravar, diga só: sim". */
export function decisaoDaResposta(r: Resposta): Decisao {
  return r === "confirmar" ? "confirmar" : r === "recusar" ? "recusar" : "interpretar";
}

/** Pergunta de segurança quando a fala não é uma confirmação clara. */
export const PEDIDO_DE_CONFIRMACAO_EXPLICITA = "Para gravar, diga só: sim. Para desistir, diga: não.";

/** Um "sim" só decide quando há UMA proposta pendente; com várias, não executa nenhuma e pergunta qual (revisão final, A4). */
export function perguntaQualProposta(pendentes: { resumo: string }[]): string | null {
  if (pendentes.length < 2) return null;
  const curto = (r: string) => {
    const l = String(r ?? "").split("\n")[0].trim();
    return l.length > 80 ? `${l.slice(0, 77)}...` : l;
  };
  return `Tenho ${pendentes.length} pedidos esperando e não gravei nenhum. ${pendentes.map((p, i) => `${i + 1}: ${curto(p.resumo)}`).join(". ")}. Diga qual quer gravar, repetindo só esse pedido.`;
}

/** Fala do resultado: sempre diz o que foi gravado e o que falhou, nunca esconde sucesso parcial. */
export function falaDosResultados(resultados: { ok: boolean; mensagem: string }[]): string {
  const certos = resultados.filter((r) => r.ok).map((r) => r.mensagem);
  const falhos = resultados.filter((r) => !r.ok).map((r) => r.mensagem);
  if (!falhos.length) return `Feito. ${certos.join(" ")}`;
  if (!certos.length) return `Não consegui gravar. ${falhos.join(" ")}`;
  return `Gravei só parte. Gravado: ${certos.join(" ")} Não gravado: ${falhos.join(" ")}`;
}
