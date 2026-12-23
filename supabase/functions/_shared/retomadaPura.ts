// Retomar operação interrompida (prompt mestre §15 item 11, #841). PURO. Nunca reexecuta: só decide se a proposta que falhou pode
// ser PEDIDA de novo. O resultado é uma proposta NOVA (cartão, "Confirmar", executor do banco), com os mesmos args.
// Idempotência: os args seguem iguais (a chave "assistente-<id>" de criar faz o banco devolver a reserva que já existe) e a
// nova proposta leva sessao = "retomada:<id>": enquanto houver uma aguardando ou concluída, não se abre outra.

/** Estados de bot_operacoes de uma execução que não terminou bem (a única que se pode retomar). */
export const ESTADOS_RETOMAVEIS = ["falhou", "parcialmente_concluida", "interrompida"] as const;
/** Propostas de memória têm o conteúdo apagado quando falham (208): não há o que refazer. */
const SEM_RETOMADA = new Set(["memoria_salvar", "memoria_corrigir", "memoria_remover"]);

export type PropostaQueFalhou = {
  id: string;
  user_id: string;
  tipo: string;
  estado: string;
  resumo: string;
  args: Record<string, unknown> | null;
  reserva_id: string | null;
  alvo_id: string | null;
  preco_oficial: number | null;
  valor_solicitado: number | null;
};

export const sessaoDaRetomada = (propostaId: string): string => `retomada:${propostaId}`;

export type Avaliada = { ok: true; aviso: string | null } | { ok: false; erro: string };

export function avaliarRetomada(o: {
  proposta: PropostaQueFalhou | null;
  /** estado da bot_operacoes ligada à proposta (null = sem operação registrada) */
  operacao: string | null;
  usuario: { id: string; papel: string };
  jaRetomada: boolean;
}): Avaliada {
  const p = o.proposta;
  if (!p) return { ok: false, erro: "Proposta não encontrada." };
  if (p.user_id !== o.usuario.id && o.usuario.papel !== "admin") return { ok: false, erro: "Essa proposta é de outra pessoa." };
  if (SEM_RETOMADA.has(p.tipo)) return { ok: false, erro: "Memória não se retoma: peça de novo, dizendo o texto." };
  if (p.estado !== "falhou") return { ok: false, erro: `Só se retoma proposta que falhou; esta está "${p.estado}".` };
  if (!o.operacao || !(ESTADOS_RETOMAVEIS as readonly string[]).includes(o.operacao)) {
    return { ok: false, erro: `A operação dessa proposta está "${o.operacao ?? "sem registro"}": só se retoma a que falhou, ficou pela metade ou foi interrompida.` };
  }
  if (!p.args || typeof p.args !== "object") return { ok: false, erro: "A proposta não guardou o que fazer: peça de novo." };
  if (o.jaRetomada) return { ok: false, erro: "Essa proposta já foi retomada (há uma nova esperando ou já concluída)." };
  return {
    ok: true,
    aviso: o.operacao === "parcialmente_concluida" ? "A tentativa anterior terminou pela metade: confira a reserva na Agenda antes de confirmar." : null,
  };
}

/** Resumo do cartão da nova proposta: duas linhas "Rótulo: valor" antes do resumo original (o parser do cartão lê assim). */
export function resumoDaRetomada(p: Pick<PropostaQueFalhou, "id" | "resumo">, aviso: string | null): string {
  return [`Retomada: da proposta ${p.id.slice(0, 8)} que não terminou`, ...(aviso ? [`Aviso: ${aviso}`] : []), p.resumo].join("\n");
}
