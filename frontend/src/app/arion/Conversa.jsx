import { FadeIn } from "../../ui/motion/index.js";
import CartaoDeOperacao from "./CartaoDeOperacao.jsx";

function Bolha({ m, ...cartao }) {
  if (m.papel === "usuario") {
    return (
      <FadeIn className="flex justify-end">
        <p
          className="m-0 rounded-[20px] rounded-br-md px-4 py-2.5 max-w-[86%] text-[16px] leading-snug whitespace-pre-line"
          style={{
            background: "var(--arion-superficie-alta)",
            color: "var(--arion-texto)",
            overflowWrap: "anywhere",
          }}
        >
          {m.texto}
        </p>
      </FadeIn>
    );
  }
  return (
    <FadeIn className="max-w-[94%]">
      {m.texto && (
        <p
          className="m-0 text-[16px] leading-relaxed whitespace-pre-line"
          style={{ color: "var(--arion-texto)", overflowWrap: "anywhere" }}
        >
          {m.texto}
        </p>
      )}
      {(m.acoes ?? []).map((a) => (
        <CartaoDeOperacao key={a.id ?? a.proposta_id} acao={a} {...cartao} />
      ))}
      {(m.correcoes ?? []).map((c) => (
        <p
          key={c.id}
          className="m-0 mt-2 text-[14px]"
          style={{ color: "var(--arion-texto-suave)" }}
        >
          {c.fora ? "Tirada da fila de correções." : `Registrei para correção: ${c.o_que_errou}`}
        </p>
      ))}
    </FadeIn>
  );
}

/** A conversa: o texto é o centro; o cartão de operação aparece no ponto da fala em que nasceu. */
export default function Conversa({ mensagens, corrigindoId, onConfirmar, onCorrigir, onCancelar }) {
  return (
    <div role="log" aria-label="Conversa com o Arion" className="flex flex-col gap-5">
      {mensagens.map((m) => (
        <Bolha
          key={m.id}
          m={m}
          corrigindoId={corrigindoId}
          onConfirmar={onConfirmar}
          onCorrigir={onCorrigir}
          onCancelar={onCancelar}
        />
      ))}
    </div>
  );
}
