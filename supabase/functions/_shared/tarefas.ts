// Livro-razão das rodadas agendadas (database/162) — I/O, MELHOR ESFORÇO: NUNCA lança.
// Só registra rodada que FALHOU (exceção) ou terminou com falhas; rodada normal não grava nada.
// O erro original é sempre relançado: o chamador se comporta exatamente como antes.
import { chaveDaComunicacao, chaveDaRodada, classificar, erroCurto, type TipoDeTarefa } from "./tarefaPura.ts";

export type Contagens = Record<string, number>;
export type DepsTarefa = {
  iniciar: (tipo: TipoDeTarefa, chave: string, dados: Contagens) => Promise<string | null>;
  terminar: (id: string, resultado: Contagens, erro: string, gravidade: string) => Promise<void>;
  agora: () => Date;
};

const logErro = (etapa: string, err: unknown) =>
  console.error(JSON.stringify({ evento: "bot_tarefa_erro", etapa, erro: erroCurto(err) }));

const padrao: DepsTarefa = {
  agora: () => new Date(),
  async iniciar(tipo, chave, dados) {
    const { supabaseAdmin } = await import("./supabaseAdmin.ts"); // import tardio: o teste não precisa dos secrets
    const { data, error } = await supabaseAdmin.rpc("rpc_tarefa_iniciar", { p_tipo: tipo, p_chave: chave, p_dados: dados });
    if (error) throw error;
    return (data as { id?: string } | null)?.id ?? null;
  },
  async terminar(id, resultado, erro, gravidade) {
    const { supabaseAdmin } = await import("./supabaseAdmin.ts");
    const { error } = await supabaseAdmin.rpc("rpc_tarefa_terminar", {
      p_id: id, p_estado: "falhou", p_resultado: resultado, p_erro: erro, p_gravidade: gravidade,
    });
    if (error) throw error;
  },
};

async function registrarFalha(
  tipo: TipoDeTarefa, contagens: Contagens, erro: unknown, deps: DepsTarefa, chave = chaveDaRodada(tipo, deps.agora()), gravidade = classificar(erro).gravidade,
): Promise<void> {
  try {
    const id = await deps.iniciar(tipo, chave, contagens);
    if (id) await deps.terminar(id, contagens, erroCurto(erro), gravidade);
  } catch (err) {
    logErro("registrar", err);
  }
}

/** Executa a rodada. `anotar` recebe só contagens (`falhas` > 0 faz a rodada contar como falha). */
export async function comTarefa<T>(
  tipo: TipoDeTarefa,
  fn: (anotar: (c: Contagens) => void) => Promise<T>,
  deps: DepsTarefa = padrao,
): Promise<T> {
  let contagens: Contagens = {};
  let resultado: T;
  try {
    resultado = await fn((c) => {
      contagens = c;
    });
  } catch (err) {
    await registrarFalha(tipo, contagens, err, deps);
    throw err;
  }
  if ((contagens.falhas ?? 0) > 0) await registrarFalha(tipo, contagens, `${contagens.falhas} falha(s) na rodada`, deps);
  return resultado;
}

/** Operação gravada mas o envio ao passageiro falhou (D1): pendência da equipe na hora (gravidade alta), sem nova mensagem. */
export const registrarFalhaDeComunicacao = (conversationId: string, mensagemId: string, feitos: number, erro: unknown, deps: DepsTarefa = padrao) =>
  registrarFalha("comunicacao", { feitos }, erro, deps, chaveDaComunicacao(conversationId, mensagemId), "alta");
