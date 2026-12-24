import { ArrowUp, Check, Mic, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { relogio } from "../../domain/assistente.js";
import { gravacaoDisponivel } from "../../hooks/useGravador.js";
import { useVoz } from "../../hooks/useVoz.js";
import { Spinner } from "../../ui/motion/index.js";
import { Onda } from "../assistente/Campo.jsx";

const redondo =
  "btn-press w-12 h-12 rounded-full flex items-center justify-center shrink-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--arion-ambar)]";
const moldura = {
  background: "var(--arion-superficie)",
  boxShadow: "inset 0 0 0 1px var(--arion-borda-campo)",
};

/**
 * Entrada do pedido: escrever ou falar. A letra tem 16 px (menor que isso o iPhone dá zoom).
 * `valorInicial` = { texto, n }: o "Corrigir" e as sugestões escrevem o começo do pedido e põem o cursor no fim.
 * `onFala` recebe o texto transcrito (padrão: envia como pedido). `onEstadoDaVoz` avisa o personagem.
 */
export default function Entrada({
  pensando,
  valorInicial,
  correcao,
  onCancelarCorrecao,
  onEnviar,
  onFala,
  onErro,
  onEstadoDaVoz,
}) {
  const [texto, setTexto] = useState("");
  const area = useRef(null);
  const voz = useVoz({ onTexto: onFala ?? onEnviar, onErro });
  const { gravando, transcrevendo, nivel } = voz;

  useEffect(() => {
    onEstadoDaVoz?.({ gravando, transcrevendo, nivel });
  }, [gravando, transcrevendo, nivel, onEstadoDaVoz]);

  // cresce até 5 linhas
  // biome-ignore lint/correctness/useExhaustiveDependencies: a altura depende do texto
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }, [texto]);

  useEffect(() => {
    if (!valorInicial?.n) return;
    setTexto(valorInicial.texto);
    requestAnimationFrame(() => {
      const el = area.current;
      el?.focus();
      el?.setSelectionRange(valorInicial.texto.length, valorInicial.texto.length);
    });
  }, [valorInicial]);

  const mandar = () => {
    if (!texto.trim() || pensando) return;
    onEnviar(texto);
    setTexto("");
  };

  if (gravando || transcrevendo || voz.preparando) {
    return (
      <output
        className="flex items-center gap-2 rounded-[28px] p-2"
        style={{ ...moldura, boxShadow: "inset 0 0 0 1px var(--arion-ambar)" }}
        aria-label={transcrevendo ? "Entendendo a fala" : "Ouvindo"}
      >
        <button
          type="button"
          onClick={voz.cancelar}
          disabled={transcrevendo}
          aria-label="Cancelar a fala"
          className={`${redondo} disabled:opacity-40`}
          style={{ color: "var(--arion-texto-suave)" }}
        >
          <X size={20} aria-hidden="true" />
        </button>
        {transcrevendo || voz.preparando ? (
          <div
            className="flex-1 flex items-center justify-center gap-2 text-[15px]"
            style={{ color: "var(--arion-texto-suave)" }}
          >
            <Spinner /> {transcrevendo ? "Entendendo" : "Ligando o microfone"}
          </div>
        ) : (
          <>
            <Onda nivel={nivel} />
            <span
              className="text-[14px] w-10 text-right"
              style={{ color: "var(--arion-texto-suave)", fontVariantNumeric: "tabular-nums" }}
            >
              {relogio(voz.ms)}
            </span>
          </>
        )}
        <button
          type="button"
          onClick={() => voz.parar()}
          disabled={!gravando}
          aria-label="Terminar a fala"
          className={`${redondo} disabled:opacity-40`}
          style={{ background: "var(--arion-ambar)", color: "var(--arion-texto-sobre-ambar)" }}
        >
          <Check size={20} aria-hidden="true" />
        </button>
      </output>
    );
  }

  const temTexto = !!texto.trim();
  return (
    <>
      {correcao && (
        <div className="ar-chip-correcao" data-testid="arion-corrigindo">
          <span className="ar-chip-correcao-texto">Corrigindo: {correcao.resumo}</span>
          <button
            type="button"
            className="ar-icone btn-press"
            aria-label="Cancelar a correção"
            onClick={onCancelarCorrecao}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          mandar();
        }}
        className="flex items-end gap-1.5 rounded-[28px] p-2 focus-within:shadow-[0_0_0_2px_var(--arion-ambar)]"
        style={moldura}
      >
        <textarea
          ref={area}
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              mandar();
            }
          }}
          rows={1}
          placeholder="Peça, pergunte ou ensine"
          aria-label="Pedido para o Arion"
          enterKeyHint="send"
          autoComplete="off"
          className="assistente-campo flex-1 min-w-0 bg-transparent outline-none resize-none px-3 py-3"
          style={{ color: "var(--arion-texto)", fontSize: 16, lineHeight: 1.4, maxHeight: 132 }}
        />
        {temTexto || !gravacaoDisponivel() ? (
          <button
            type="submit"
            disabled={!temTexto || pensando}
            aria-label="Enviar"
            className={`${redondo} disabled:opacity-40`}
            style={{ background: "var(--arion-ambar)", color: "var(--arion-texto-sobre-ambar)" }}
          >
            {pensando ? <Spinner /> : <ArrowUp size={21} strokeWidth={2.4} aria-hidden="true" />}
          </button>
        ) : (
          <button
            type="button"
            disabled={pensando}
            onClick={voz.iniciar}
            aria-label="Falar o pedido"
            className={`${redondo} disabled:opacity-40`}
            style={{ background: "var(--arion-ambar)", color: "var(--arion-texto-sobre-ambar)" }}
          >
            {pensando ? <Spinner /> : <Mic size={21} aria-hidden="true" />}
          </button>
        )}
      </form>
    </>
  );
}
