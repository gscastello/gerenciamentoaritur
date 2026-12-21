// Idempotência do webhook em 3 estados (puro, sem rede). 'desconhecido' = não deu para saber:
// quem chama NÃO processa, NÃO grava no negócio e NÃO responde ao cliente.
export type Reivindicacao = "novo" | "processado" | "desconhecido";

type Retorno = { data?: unknown; error?: unknown };

export function traduzirReivindicacao(r: Retorno | null | undefined): Reivindicacao {
  if (!r || r.error) return "desconhecido";
  if (r.data === "novo" || r.data === "processado") return r.data;
  return "desconhecido";
}

/**
 * Chama a função do banco (injetada) e nunca lança: falha de rede/consulta vira 'desconhecido', depois de tentar de
 * novo (`esperas`, em ms). Repetir é seguro: o insert é atômico; se o primeiro tinha gravado, volta 'processado' e a
 * mensagem, que ficou 'em_processamento', é avisada pela vigia (database/163).
 */
export async function reivindicar(chamar: () => PromiseLike<Retorno>, esperas = [300, 1200]): Promise<Reivindicacao> {
  for (let i = 0;; i++) {
    let r: Reivindicacao;
    try {
      r = traduzirReivindicacao(await chamar());
    } catch {
      r = "desconhecido";
    }
    if (r !== "desconhecido" || i >= esperas.length) return r;
    await new Promise((ok) => setTimeout(ok, esperas[i]));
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
