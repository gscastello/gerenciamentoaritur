// Idempotência do webhook em 3 estados (puro, sem rede). 'desconhecido' = não deu para saber:
// quem chama NÃO processa, NÃO grava no negócio e NÃO responde ao cliente.
export type Reivindicacao = "novo" | "processado" | "desconhecido";

type Retorno = { data?: unknown; error?: unknown };

export function traduzirReivindicacao(r: Retorno | null | undefined): Reivindicacao {
  if (!r || r.error) return "desconhecido";
  if (r.data === "novo" || r.data === "processado") return r.data;
  return "desconhecido";
}

/** Chama a função do banco (injetada) e nunca lança: falha de rede/consulta vira 'desconhecido'. */
export async function reivindicar(chamar: () => PromiseLike<Retorno>): Promise<Reivindicacao> {
  try {
    return traduzirReivindicacao(await chamar());
  } catch {
    return "desconhecido";
  }
}
