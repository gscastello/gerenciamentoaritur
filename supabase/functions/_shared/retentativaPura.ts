// Retentativa de chamadas ao modelo do Assistente (#841, lacuna 6): 429, 5xx e falha de rede/timeout tentam de novo com
// espera exponencial e jitter, dentro de um teto de tentativas e de tempo. 4xx que não é 429 NÃO repete (pedido inválido
// repetido é o mesmo erro). Módulo puro: relógio, sono e sorteio entram por parâmetro.

export const MENSAGEM_ESGOTOU = "O Arion não respondeu agora. Nada foi alterado.";

/** Esgotou as tentativas ou o tempo: nada foi gravado (a chamada ao modelo é só leitura). `detalhe` é para o log, não para o usuário. */
export class ModeloIndisponivelError extends Error {
  constructor(public detalhe: string) {
    super(MENSAGEM_ESGOTOU);
    this.name = "ModeloIndisponivelError";
  }
}

export function statusRepetivel(status: number): boolean {
  return status === 429 || status >= 500;
}

/** Espera antes da tentativa seguinte (tentativa = 1, 2, ...): 1 s, 2 s, 4 s... até o teto, com jitter total (0 a 100%). */
export function esperaMs(tentativa: number, aleatorio: () => number = Math.random, baseMs = 1000, tetoMs = 8000): number {
  return Math.round(Math.min(tetoMs, baseMs * 2 ** (tentativa - 1)) * Math.min(1, Math.max(0, aleatorio())));
}

export type OpcoesDeRetentativa = {
  maxTentativas?: number; // total de chamadas, 1ª inclusa
  orcamentoMs?: number; // tempo total desde a 1ª chamada; passou disso, não repete
  agora?: () => number;
  dormir?: (ms: number) => Promise<void>;
  aleatorio?: () => number;
};

/**
 * Chama `fazer` até dar certo. Devolve a resposta quando `ok` OU quando o erro não é repetível (o chamador trata o 4xx como
 * sempre tratou). Lança ModeloIndisponivelError quando 429/5xx/rede esgotam tentativas ou tempo.
 */
export async function comRetentativa(fazer: () => Promise<Response>, op: OpcoesDeRetentativa = {}): Promise<Response> {
  const max = op.maxTentativas ?? 3;
  const orcamento = op.orcamentoMs ?? 100_000;
  const agora = op.agora ?? Date.now;
  const dormir = op.dormir ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const inicio = agora();
  let maior = 0; // a próxima tentativa pode demorar tanto quanto a mais lenta até aqui
  for (let tentativa = 1; ; tentativa++) {
    let detalhe: string;
    const t0 = agora();
    try {
      const res = await fazer();
      if (res.ok || !statusRepetivel(res.status)) return res;
      detalhe = `API ${res.status}: ${(await res.text()).slice(0, 200)}`;
    } catch (err) {
      detalhe = `rede/timeout: ${String(err).slice(0, 200)}`;
    }
    maior = Math.max(maior, agora() - t0);
    const espera = esperaMs(tentativa, op.aleatorio);
    if (tentativa >= max || agora() - inicio + espera + maior >= orcamento) throw new ModeloIndisponivelError(`${detalhe} (tentativa ${tentativa} de ${max})`);
    await dormir(espera);
  }
}
