// Execução cercada de registro (database/159) — sem rede: as dependências entram por parâmetro.
import { camposDivergentes, conferirResultado, estadoPelaVerificacao, type LinhaRelida, type PedidoEsperado } from "./operacaoPura.ts";

export type Registro = {
  chave: string;
  conversationId: string;
  acao: "criar" | "alterar" | "cancelar" | "espera";
  reservationId?: string | null;
  estado: string;
  dados?: Record<string, unknown>;
  mensagemId?: number | null;
};

export type Deps = {
  registrar: (r: Registro) => Promise<void>;
  reler: (reservationId: string) => Promise<LinhaRelida | null>;
};

export function erroDeOperacao(err: unknown) {
  console.error(JSON.stringify({ evento: "bot_erro", etapa: "operacao", erro: String((err as { message?: string })?.message ?? err).slice(0, 200) }));
}

/**
 * Executa a gravação do Arion cercada de registro: 'em_execucao' antes; depois relê e grava
 * 'concluida' / 'parcialmente_concluida' (e o evento bot_verificacao_divergiu) ou 'falhou' se lançou.
 * O erro da gravação sobe igual; o registro nunca atrapalha.
 */
export async function executarComRegistro<T>(
  op: { chave: string; conversationId: string; acao: Registro["acao"]; reservationId?: string | null; mensagemId?: number | null; pedido: PedidoEsperado; /** dados completos do pedido (database/236): só vão ao banco, nunca ao log */ dados?: Record<string, unknown> },
  executar: () => Promise<T>,
  idDaReserva: (r: T) => string | null | undefined,
  deps: Deps,
): Promise<T> {
  // o registro nunca atrapalha a gravação, nem se a dependência lançar
  const registrar = (r: Registro) => deps.registrar(r).catch(erroDeOperacao);
  const base = { chave: op.chave, conversationId: op.conversationId, acao: op.acao, mensagemId: op.mensagemId };
  await registrar({ ...base, reservationId: op.reservationId, estado: "em_execucao", dados: { pedido: op.pedido, ...(op.dados ? { dados: op.dados } : {}) } });
  let r: T;
  try {
    r = await executar();
  } catch (err) {
    const codigo = String((err as { code?: string })?.code ?? (err as Error)?.name ?? "erro").slice(0, 80);
    await registrar({ ...base, reservationId: op.reservationId, estado: "falhou", dados: { erro: codigo } });
    throw err;
  }
  try {
    const id = op.reservationId ?? idDaReserva(r) ?? null;
    const linha = id ? await deps.reler(id) : null;
    const conf = conferirResultado(op.pedido, linha);
    const estado = estadoPelaVerificacao(linha, conf);
    if (estado !== "concluida") {
      console.error(JSON.stringify({ evento: "bot_verificacao_divergiu", acao: op.acao, campos: camposDivergentes(conf.divergencias) }));
    }
    await registrar({
      ...base,
      reservationId: id,
      estado,
      dados: { resultado: { reservation_id: id, status: linha?.status ?? null }, verificacao: conf },
    });
  } catch (err) {
    erroDeOperacao(err);
  }
  return r;
}

