// Pedido ao respondente (parte pura do atender.ts): a chave de cache e o texto do .pedido.txt.
// O cabeçalho MODELO/REP existe só para o respondente saber quem ele faz; NÃO entra na chave (as respostas
// guardadas continuam valendo).
export type Modelo = "haiku" | "sonnet";

async function sha256(t: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** `pedido` = JSON de {instrucoes, ferramentas, mensagens} sem cache_control. Igual à chave que o atender.ts sempre usou. */
export async function chaveDoPedido(modelo: Modelo, pedido: string, rep: number): Promise<string> {
  return (await sha256(modelo + pedido + (rep ? `|rep${rep}` : ""))).slice(0, 32);
}

export async function idDasInstrucoes(fixo: string): Promise<string> {
  return (await sha256(fixo)).slice(0, 12);
}

export function textoDoPedido(e: { idFixo: string; modelo: Modelo; rep: number; porTurno: string; mensagens: string }): string {
  return `MODELO: ${e.modelo}\nREP: ${e.rep}\nINSTRUCOES FIXAS: instrucoes-${e.idFixo}.txt (ler uma vez)\n\n=== DESTA CONVERSA/TURNO ===\n${e.porTurno}\n\n=== MENSAGENS (JSON) ===\n${e.mensagens}`;
}

/** Lê o cabeçalho de um .pedido.txt. Pedido antigo (sem MODELO) vem com `modelo: null`: o respondente trata como sonnet. */
export function lerCabecalho(txt: string): { modelo: Modelo | null; rep: number; instrucoes: string | null } {
  const m = txt.match(/^MODELO: (haiku|sonnet)$/m)?.[1] as Modelo | undefined;
  const rep = Number(txt.match(/^REP: (\d+)$/m)?.[1] ?? 0);
  const instrucoes = txt.match(/^INSTRUCOES FIXAS: (instrucoes-[0-9a-f]+\.txt)/m)?.[1] ?? null;
  return { modelo: m ?? null, rep, instrucoes };
}
