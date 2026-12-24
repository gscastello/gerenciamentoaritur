import { Check, Wrench, X } from "lucide-react";
import { useEffect, useState } from "react";
import { estadoDoCartao } from "../../domain/assistente.js";
import { FadeIn, Presence, ProgressBar } from "../../ui/motion/index.js";
import { C } from "../tabShared.jsx";

const TITULO_DA_ACAO = {
  criar: "Nova reserva",
  mudar: "Mudar reserva",
  cancelar: "Cancelar reserva",
  lancar_rascunho: "Lançar reserva pronta",
  descartar_rascunho: "Descartar reserva pronta",
  resolver_pendencia: "Fechar pendência",
  // o que o sócio informa ou corrige vira aprendizado do bot (issue #318)
  ensinar: "Ensinar ao bot",
  ensinar_lugar: "Ensinar lugar ao bot",
  // hábito de um passageiro (issue #328)
  costume: "Endereço de costume",
  instruir_cliente: "Instrução sobre o passageiro",
};

const ROTULO_ESTADO = {
  executando: "Gravando",
  concluida: "Feito",
  falhou: "Não gravou",
  expirada: "Expirada",
  recusada: "Recusada",
  substituida: "Substituída",
};

/** Linha de texto por estado; o resultado do servidor (ou a frase fixa) aparece por baixo. */
const TEXTO_DO_ESTADO = {
  expirada: "Essa proposta expirou e não pode mais ser confirmada. Peça de novo.",
  recusada: "Nada foi alterado.",
  substituida: "Foi trocada por uma proposta mais nova.",
};

/** Reavalia o cartão quando a validade chega, sem depender de outra ação na tela. */
function useReavaliarNaValidade(expiraEm, ativo) {
  const [, setAgora] = useState(0);
  useEffect(() => {
    const falta = Date.parse(expiraEm) - Date.now();
    if (!ativo || !(falta > 0)) return undefined;
    const t = setTimeout(() => setAgora((n) => n + 1), Math.min(falta + 50, 2 ** 31 - 1));
    return () => clearTimeout(t);
  }, [expiraEm, ativo]);
}

/** A primeira linha da proposta é o que decide (dia, sentido, quem); o resto, os detalhes. */
function linhasDaProposta(descricao) {
  const [primeira, ...resto] = String(descricao ?? "").split("\n");
  return { primeira, resto: resto.filter(Boolean) };
}

export function CartaoDeAcao({ acao, onConfirmar, onDescartar }) {
  useReavaliarNaValidade(acao.expira_em, acao.estado === "aguardando");
  const estado = estadoDoCartao(acao);
  const aberta = estado === "aguardando";
  const ruim = estado === "falhou" || estado === "expirada" || Boolean(acao.erro);
  const titulo = TITULO_DA_ACAO[acao.tipo] ?? "Ação";
  const { primeira, resto } = linhasDaProposta(acao.descricao);
  const fixo = TEXTO_DO_ESTADO[estado];
  const resultado = acao.resultado || fixo;
  return (
    <FadeIn
      variant="pop"
      data-acao={estado}
      className="rounded-2xl mt-3 overflow-hidden"
      style={{
        background: C.panel2,
        boxShadow: `inset 0 0 0 1px ${ruim ? C.red : aberta ? C.rubro : C.border}`,
        opacity:
          estado === "recusada" || estado === "substituida" || estado === "expirada" ? 0.65 : 1,
        transition: "opacity var(--motion-base) var(--ease-out-quart)",
      }}
    >
      <div className="px-4 pt-3.5 pb-3" style={{ overflowWrap: "anywhere" }}>
        <div
          className="flex items-center justify-between gap-2 text-[13px]"
          style={{ color: C.inkSoft }}
        >
          <span>{titulo}</span>
          <Presence when={!aberta} duration={120}>
            {() => (
              <span
                className="flex items-center gap-1 font-semibold"
                style={{ color: ruim ? C.red : C.ink }}
              >
                {estado === "concluida" && <Check size={14} />}
                {estado === "concluida" && acao.replay
                  ? "Já foi concluída"
                  : (ROTULO_ESTADO[estado] ?? estado)}
              </span>
            )}
          </Presence>
        </div>
        <div className="text-[16px] font-semibold mt-1 leading-snug" style={{ color: C.ink }}>
          {primeira}
        </div>
        {resto.map((l) => (
          <div key={l} className="text-[14px] mt-0.5 leading-snug" style={{ color: C.inkSoft }}>
            {l}
          </div>
        ))}
        {acao.aviso && (
          <div className="text-[13px] mt-2" style={{ color: C.rota }}>
            {acao.aviso}
          </div>
        )}
        {acao.valor_solicitado != null && (
          <div className="text-[13px] mt-1" style={{ color: C.rota }}>
            O valor pedido (R$ {String(acao.valor_solicitado).replace(".", ",")}) difere da tabela:
            vale a tabela.
          </div>
        )}
        {acao.erro && (
          <div className="text-[13px] mt-2" style={{ color: C.red }}>
            {acao.erro}
          </div>
        )}
        {resultado && (
          <div
            className="text-[13px] mt-2"
            role={estado === "falhou" ? "alert" : undefined}
            style={{ color: ruim ? C.red : C.inkSoft }}
          >
            {resultado}
          </div>
        )}
        {estado === "executando" && (
          <div className="mt-3">
            <ProgressBar
              label={acao.decisao === "recusar" ? "Cancelando a proposta" : "Gravando no app"}
            />
          </div>
        )}
      </div>
      <Presence when={aberta} duration={120}>
        {(est) => (
          <div
            className="flex gap-2 px-3 pb-3"
            style={{
              opacity: est === "entered" ? 1 : 0,
              transition: "opacity 120ms var(--ease-in)",
            }}
          >
            <button
              type="button"
              disabled={!aberta}
              onClick={() => aberta && onConfirmar(acao)}
              className="btn-press flex-1 flex items-center justify-center gap-2 rounded-xl min-h-[48px] text-[15px] font-semibold disabled:opacity-40"
              style={{ background: C.brand, color: C.onBrand }}
            >
              <Check size={17} /> {acao.erro ? "Tentar de novo" : "Confirmar"}
            </button>
            <button
              type="button"
              disabled={!aberta}
              onClick={() => aberta && onDescartar(acao)}
              className="btn-press flex items-center justify-center gap-1.5 rounded-xl min-h-[48px] px-4 text-[15px] disabled:opacity-40"
              style={{ background: C.panel, color: C.inkSoft }}
            >
              <X size={16} /> Cancelar
            </button>
          </div>
        )}
      </Presence>
    </FadeIn>
  );
}

/** "Registrado para o Claude corrigir": o assistente guardou o erro explicado (issue #516). */
export function CartaoDeCorrecao({ correcao, onDescartar }) {
  return (
    <FadeIn
      variant="pop"
      className="rounded-2xl mt-3 px-4 py-3 flex items-start gap-3"
      style={{ background: C.panel2, opacity: correcao.fora ? 0.55 : 1 }}
    >
      <Wrench size={17} className="shrink-0 mt-0.5" style={{ color: C.inkSoft }} />
      <div className="flex-1 min-w-0" style={{ overflowWrap: "anywhere" }}>
        <div className="text-[13px] font-semibold" style={{ color: C.ink }}>
          {correcao.fora ? "Tirada da fila do Claude" : "Registrado para o Claude corrigir"}
        </div>
        <div className="text-[13px] mt-0.5" style={{ color: C.inkSoft }}>
          {correcao.o_que_errou}
        </div>
        <div className="text-[13px]" style={{ color: C.inkSoft }}>
          Certo: {correcao.o_certo}
        </div>
      </div>
      {!correcao.fora && (
        <button
          type="button"
          onClick={() => onDescartar(correcao.id)}
          aria-label="Tirar da fila do Claude"
          className="btn-press w-11 h-11 -mr-2 -my-1.5 rounded-xl flex items-center justify-center shrink-0"
          style={{ color: C.inkFaint }}
        >
          <X size={16} />
        </button>
      )}
    </FadeIn>
  );
}
