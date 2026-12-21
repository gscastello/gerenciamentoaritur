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

export type EstadoDaMensagem = "concluida" | "falhou" | "ignorada";

/** Desfecho do turno -> estado gravado na mensagem. Erro curto: só tipo/código, nunca texto (pode ter dado de cliente). */
export function estadoDaMensagem(d: { ignorada?: boolean; erro?: unknown }): { estado: EstadoDaMensagem; erro: string | null } {
  if (d.erro !== undefined && d.erro !== null) {
    const e = d.erro as { code?: unknown; name?: unknown };
    return { estado: "falhou", erro: String(e?.code ?? e?.name ?? "erro").slice(0, 80) };
  }
  return { estado: d.ignorada ? "ignorada" : "concluida", erro: null };
}
